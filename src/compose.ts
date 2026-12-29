/**
 * Template parts (subject, HTML, text): the checks that run when a template is saved or a
 * definition is made, and the rendering that runs when a mail is sent or previewed.
 *
 * One code path for both, so a code default and a team's version obey exactly the same rules
 * (RFC-0036 §4–5):
 *
 * 1. input rules per part: types, lengths, sizes, no control or private-use characters;
 * 2. parse (grammar), check (declared variables, kinds), placeholder positions (HTML);
 * 3. render every branch with the structural samples and sanitise: anything the sanitiser would
 *    remove is an issue (`unsafe_html`), so the editor sees it instead of losing it silently;
 * 4. render subject and text with the samples (size, subject rules).
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'
import { issue } from './errors.ts'
import { checkPlaceholders } from './html/placeholders.ts'
import { sanitizeHtml } from './html/sanitize.ts'
import { INVISIBLE_CLASS } from './invisible.ts'
import { checkTemplate, type PartMode } from './template/check.ts'
import { parseTemplate, type TemplateNode, type TemplateProblem } from './template/parse.ts'
import {
  estimateStaticBytes,
  estimateSteps,
  MAX_RENDER_STEPS,
  RenderError,
  renderBudget,
  renderNodes,
} from './template/render.ts'
import { type CheckedData, sampleData, structuralData, type Variables } from './variables.ts'

/**
 * The three parts of a template as written.
 *
 * @example
 * const parts: TemplateParts = { subject: 'Welcome, {{ name }}', html: '<p>Hi {{ name }}</p>', text: 'Hi {{ name }}' }
 */
export interface TemplateParts {
  readonly subject: string
  readonly html: string
  readonly text?: string | null
}

/** A checked template: its parts and their parsed trees. */
export interface CompiledTemplate {
  readonly parts: TemplateParts
  readonly subject: readonly TemplateNode[]
  readonly html: readonly TemplateNode[]
  readonly text: readonly TemplateNode[] | undefined
  /** Offsets of HTML variable tags inside a URL attribute after its start (percent-encoded). */
  readonly encode?: ReadonlySet<number>
}

/** The size limits that apply. */
export interface PartLimits {
  /** Per HTML or text source, in UTF-8 bytes. */
  readonly maxTemplateBytes: number
  /** Per rendered part, in UTF-8 bytes. */
  readonly maxRenderedBytes: number
  /** The most items of one list at send time (default 200): the save-time work estimate uses it. */
  readonly maxListItems?: number
  /**
   * Accept `http:` links and images and `http:` values in `url` variables (the app's `allowHttp`;
   * default `false`: `https:` only).
   */
  readonly allowHttp?: boolean
}

/** The longest subject source and rendered subject, in code points. */
export const MAX_SUBJECT = 255

/**
 * Characters no template source may contain: C0 controls (in the subject also tab and newlines),
 * DEL, C1 controls, line and paragraph separators, the private-use area (the placeholder check
 * uses private-use markers), and invisible characters (`src/invisible.ts`).
 */
const BODY_FORBIDDEN = new RegExp(
  `[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u2028\\u2029\\ue000-\\uf8ff${INVISIBLE_CLASS}]`,
  'u',
)
const SUBJECT_FORBIDDEN = new RegExp(
  `[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\ue000-\\uf8ff${INVISIBLE_CLASS}]`,
  'u',
)

/** What a value may never bring into a subject: a line break or another control character. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this finds.
const SUBJECT_VALUE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** The list length assumed when the limits don't say (the settings' default). */
const DEFAULT_MAX_LIST_ITEMS = 200

/**
 * Check template parts against a set of variables; returns the compiled template, or every issue.
 *
 * @example
 * const result = compileParts(variables, { subject: 'Hi', html: '<p>Hi</p>' }, limits)
 * if (!result.ok) throw invalid(result.issues)
 */
export function compileParts(
  variables: Variables,
  input: unknown,
  limits: PartLimits,
):
  | { readonly ok: true; readonly template: CompiledTemplate }
  | { readonly ok: false; readonly issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  const record = isRecord(input) ? input : {}
  if (!isRecord(input)) issues.push(issue([], 'invalid_type', {}, 'template'))
  const subject = textPart(record['subject'], 'subject', true, limits, issues)
  const html = textPart(record['html'], 'html', true, limits, issues)
  const text =
    record['text'] === null || record['text'] === undefined
      ? undefined
      : textPart(record['text'], 'text', false, limits, issues)
  if (issues.length > 0 || subject === undefined || html === undefined) return { ok: false, issues }
  const encode = new Set<number>()
  const trees = {
    subject: parsePart(subject, 'subject', variables, issues),
    html: parsePart(html, 'html', variables, issues, encode, limits.allowHttp === true),
    text: text === undefined ? undefined : parsePart(text, 'text', variables, issues),
  }
  if (issues.length > 0 || trees.subject === undefined || trees.html === undefined)
    return { ok: false, issues }
  if (text !== undefined && trees.text === undefined) return { ok: false, issues }
  // The worst case of a send (every list full), so a saved template never runs out of budget.
  const items = limits.maxListItems ?? DEFAULT_MAX_LIST_ITEMS
  const costs = (['subject', 'html', 'text'] as const).map((part) => {
    const tree = trees[part]
    return { part, steps: tree === undefined ? 0 : estimateSteps(tree, variables, items) }
  })
  if (costs.reduce((sum, cost) => sum + cost.steps, 0) > MAX_RENDER_STEPS) {
    const worst = costs.reduce((a, b) => (b.steps > a.steps ? b : a))
    issues.push(issue([worst.part], 'too_much_work', { max: items }, worst.part))
    return { ok: false, issues }
  }
  // The template's own text alone, with every list full, must fit the rendered size: otherwise a
  // send with a full list fails however short the values are.
  // The HTML part's markup has a tighter bound: see MAX_MARKUP_BYTES.
  for (const part of ['html', 'text'] as const) {
    const tree = trees[part]
    const max =
      part === 'html'
        ? Math.min(limits.maxRenderedBytes, MAX_MARKUP_BYTES)
        : limits.maxRenderedBytes
    if (tree !== undefined && estimateStaticBytes(tree, variables, items) > max)
      issues.push(issue([part], 'too_large_with_lists', { max: items, bytes: max }, part))
  }
  if (issues.length > 0) return { ok: false, issues }
  // Every branch once, with one item per list: the sanitiser must see all of the markup.
  try {
    const all = renderNodes(trees.html, structuralData(variables), {
      mode: 'html',
      maxBytes: limits.maxRenderedBytes,
      allBranches: true,
      allowHttp: limits.allowHttp === true,
    })
    for (const item of sanitizeHtml(all, { allowHttp: limits.allowHttp === true }).removed)
      issues.push(issue(['html'], 'unsafe_html', { item }, 'html'))
  } catch (error) {
    issues.push(renderIssue(error, 'html', limits))
  }
  const template: CompiledTemplate = {
    parts: { subject, html, ...(text === undefined ? {} : { text }) },
    subject: trees.subject,
    html: trees.html,
    text: trees.text,
    ...(encode.size === 0 ? {} : { encode }),
  }
  if (issues.length === 0) {
    try {
      renderCompiled(template, sampleData(variables), limits)
    } catch (error) {
      issues.push(renderIssue(error, error instanceof SubjectError ? 'subject' : 'text', limits))
    }
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, template }
}

/**
 * A rendered mail: subject, sanitised HTML and the text part (when the template has one).
 *
 * @example
 * const mail: RenderedMail = { subject: 'Hi', html: '<p>Hi</p>', text: undefined }
 */
export interface RenderedMail {
  readonly subject: string
  readonly html: string
  readonly text: string | undefined
}

/**
 * A subject that broke a header rule: a control character or line break from a value, or too
 * long. `variable` is not known here; the message never quotes the value.
 */
export class SubjectError extends Error {
  readonly reason: 'header' | 'subject_too_long'
  constructor(reason: SubjectError['reason']) {
    super(
      reason === 'header'
        ? 'The subject would contain a line break or control character.'
        : 'The subject is too long.',
    )
    this.name = 'SubjectError'
    this.reason = reason
  }
}

/**
 * The most bytes of its own markup an HTML template may write with every list full. The rendered
 * HTML is sanitised as a whole at every send (defence in depth), and the sanitiser's cost is in
 * the tags it reads: escaped text values add none, `html` values come from code, so this bound
 * keeps the work an editor can cause per send small (a quarter of a megabyte of markup; mail
 * clients clip far shorter mails anyway).
 */
export const MAX_MARKUP_BYTES = 256_000

/**
 * Render a compiled template with checked data. The HTML is sanitised every time (defence in
 * depth: an `html` value from code, or a row written around this package, still can't add a
 * script); `html` values are also sanitised one by one as they are inserted, so one can't close
 * or reopen the template's elements.
 *
 * @throws RenderError (size, misuse), SubjectError (header rules)
 * @example
 * renderCompiled(template, data, limits)
 */
export function renderCompiled(
  template: CompiledTemplate,
  data: CheckedData,
  limits: PartLimits,
): RenderedMail {
  const budget = renderBudget()
  const allowHttp = limits.allowHttp === true
  const options = (mode: PartMode) => ({
    mode,
    maxBytes: limits.maxRenderedBytes,
    budget,
    allowHttp,
  })
  const rendered = renderNodes(template.subject, data, options('subject'))
  if (SUBJECT_VALUE_FORBIDDEN.test(rendered)) throw new SubjectError('header')
  // Invisible characters from values are removed by the renderer (see render.ts).
  const subject = rendered
  if ([...subject].length > MAX_SUBJECT) throw new SubjectError('subject_too_long')
  const renderedHtml = renderNodes(template.html, data, {
    ...options('html'),
    ...(template.encode === undefined ? {} : { encode: template.encode }),
  })
  const html = sanitizeHtml(renderedHtml, { allowHttp }).html
  const text =
    template.text === undefined ? undefined : renderNodes(template.text, data, options('text'))
  return { subject, html, text }
}

function textPart(
  value: unknown,
  name: 'subject' | 'html' | 'text',
  required: boolean,
  limits: PartLimits,
  issues: ValidationIssue[],
): string | undefined {
  if (value === undefined || value === null) {
    if (required) issues.push(issue([name], 'required', {}, name))
    return undefined
  }
  if (typeof value !== 'string') {
    issues.push(issue([name], 'invalid_type', {}, name))
    return undefined
  }
  if (value.trim() === '') {
    issues.push(issue([name], 'empty', {}, name))
    return undefined
  }
  if (name === 'subject') {
    if ([...value].length > MAX_SUBJECT)
      issues.push(issue([name], 'too_long', { max: MAX_SUBJECT }, name))
    else if (SUBJECT_FORBIDDEN.test(value))
      issues.push(issue([name], 'invalid_characters', {}, name))
    else return value
    return undefined
  }
  if (Buffer.byteLength(value, 'utf8') > limits.maxTemplateBytes) {
    issues.push(issue([name], 'too_large', { max: limits.maxTemplateBytes }, name))
    return undefined
  }
  if (BODY_FORBIDDEN.test(value) || !value.isWellFormed()) {
    issues.push(issue([name], 'invalid_characters', {}, name))
    return undefined
  }
  return value
}

function parsePart(
  source: string,
  mode: PartMode,
  variables: Variables,
  issues: ValidationIssue[],
  encode?: Set<number>,
  allowHttp = false,
): readonly TemplateNode[] | undefined {
  const parsed = parseTemplate(source)
  if (!parsed.ok) {
    issues.push(templateIssue(mode, parsed.problem))
    return undefined
  }
  const problems = checkTemplate(parsed.nodes, source, variables, mode)
  if (mode === 'html')
    problems.push(...checkPlaceholders(source, parsed.nodes, variables, encode, allowHttp))
  for (const problem of problems) issues.push(templateIssue(mode, problem))
  return problems.length === 0 ? parsed.nodes : undefined
}

/**
 * A template problem as a validation issue (`params.line`, `params.column`, and the name or limit
 * when there is one: identifiers that passed the variable-name pattern, never free text).
 *
 * @example
 * templateIssue('html', { code: 'unknown_variable', line: 1, column: 4, name: 'nmae' })
 */
export function templateIssue(field: string, problem: TemplateProblem): ValidationIssue {
  return issue(
    [field],
    problem.code,
    {
      line: problem.line,
      column: problem.column,
      ...(problem.name === undefined ? {} : { name: problem.name }),
      ...(problem.max === undefined ? {} : { max: problem.max }),
    },
    field,
  )
}

function renderIssue(error: unknown, field: string, limits: PartLimits): ValidationIssue {
  if (error instanceof SubjectError)
    return error.reason === 'header'
      ? issue(['subject'], 'invalid_characters', {}, 'subject')
      : issue(['subject'], 'subject_too_long', { max: MAX_SUBJECT }, 'subject')
  if (error instanceof RenderError && error.code === 'render_too_large')
    return issue([field], 'render_too_large', { max: limits.maxRenderedBytes }, field)
  throw error
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
