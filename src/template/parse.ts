/**
 * The template parser: source text → a tree of text, variable and section nodes (RFC-0036 §4.2).
 *
 * The whole grammar is five tags: `{{ name }}`, `{{#name}}`, `{{^name}}`, `{{/name}}`,
 * `{{! comment }}`, plus `@{{` for a literal `{{`. Anything else between `{{` and `}}` is an
 * error with its line and column. There are no expressions, dotted paths, partials, delimiter
 * changes or lambdas, and nothing here (or anywhere in the package) compiles text to code: the
 * renderer walks this tree.
 *
 * The scan is linear (`indexOf` from left to right, no backtracking regular expression over the
 * input), so a hostile template can't make parsing slow.
 *
 * @module
 */
import { isVariableName } from '../names.ts'

/** Literal text. */
export interface TextNode {
  readonly kind: 'text'
  readonly value: string
}

/** `{{ name }}`. */
export interface VariableNode {
  readonly kind: 'variable'
  readonly name: string
  /** Offset of the `{{` in the source (for positions in errors). */
  readonly offset: number
}

/** `{{#name}} … {{/name}}` or, inverted, `{{^name}} … {{/name}}`. */
export interface SectionNode {
  readonly kind: 'section'
  readonly name: string
  readonly inverted: boolean
  readonly offset: number
  readonly children: readonly TemplateNode[]
}

/** `{{! comment }}`: kept in the tree (so placeholder checks see it), never rendered. */
export interface CommentNode {
  readonly kind: 'comment'
  readonly offset: number
}

/** One node of a parsed template. */
export type TemplateNode = TextNode | VariableNode | SectionNode | CommentNode

/**
 * A problem found in a template, with its position (1-based line and column).
 *
 * @example
 * const problem: TemplateProblem = { code: 'invalid_tag', line: 1, column: 7 }
 */
export interface TemplateProblem {
  readonly code: string
  readonly line: number
  readonly column: number
  /** A variable or section name (always a valid identifier). */
  readonly name?: string
  /** A limit, for `too_deep` and `too_many_tags`. */
  readonly max?: number
}

/** The result of {@link parseTemplate}. */
export type ParseResult =
  | { readonly ok: true; readonly nodes: readonly TemplateNode[]; readonly tags: number }
  | { readonly ok: false; readonly problem: TemplateProblem }

/** Limits of one template part (RFC-0036 §4.2). */
export const MAX_DEPTH = 8
export const MAX_TAGS = 2000

interface OpenSection {
  readonly name: string
  readonly inverted: boolean
  readonly offset: number
  readonly children: TemplateNode[]
}

/**
 * Parse a template. The first syntax problem stops the parse (later ones may be consequences).
 *
 * @example
 * parseTemplate('Hi {{ name }}{{#trial}}!{{/trial}}')
 */
export function parseTemplate(source: string): ParseResult {
  const root: TemplateNode[] = []
  const stack: OpenSection[] = []
  let tags = 0
  let position = 0
  let text = ''
  const at = (offset: number, code: string, extra: Partial<TemplateProblem> = {}): ParseResult => ({
    ok: false,
    problem: { code, ...lineColumn(source, offset), ...extra },
  })
  const children = (): TemplateNode[] => stack.at(-1)?.children ?? root
  const flush = (): void => {
    if (text !== '') children().push({ kind: 'text', value: text })
    text = ''
  }
  for (;;) {
    const open = source.indexOf('{{', position)
    if (open === -1) {
      text += source.slice(position)
      break
    }
    // `@{{` is a literal `{{` (the framework's escape, Blade's too).
    if (open > 0 && source[open - 1] === '@') {
      text += `${source.slice(position, open - 1)}{{`
      position = open + 2
      continue
    }
    text += source.slice(position, open)
    const close = source.indexOf('}}', open + 2)
    if (close === -1) return at(open, 'unclosed_tag')
    tags++
    if (tags > MAX_TAGS) return at(open, 'too_many_tags', { max: MAX_TAGS })
    const inner = source.slice(open + 2, close)
    position = close + 2
    if (inner.startsWith('!')) {
      flush()
      children().push({ kind: 'comment', offset: open })
      continue
    }
    const trimmed = inner.trim()
    const sigil = trimmed.charAt(0)
    if (sigil === '#' || sigil === '^' || sigil === '/') {
      const name = trimmed.slice(1).trim()
      if (!isVariableName(name)) return at(open, 'invalid_tag')
      flush()
      if (sigil === '/') {
        const current = stack.pop()
        if (current === undefined) return at(open, 'unexpected_close')
        if (current.name !== name) return at(open, 'mismatched_section', { name: current.name })
        children().push({
          kind: 'section',
          name: current.name,
          inverted: current.inverted,
          offset: current.offset,
          children: current.children,
        })
        continue
      }
      if (stack.length >= MAX_DEPTH) return at(open, 'too_deep', { max: MAX_DEPTH })
      stack.push({ name, inverted: sigil === '^', offset: open, children: [] })
      continue
    }
    if (!isVariableName(trimmed)) return at(open, 'invalid_tag')
    flush()
    children().push({ kind: 'variable', name: trimmed, offset: open })
  }
  flush()
  const unclosed = stack.at(-1)
  if (unclosed !== undefined)
    return at(unclosed.offset, 'unclosed_section', { name: unclosed.name })
  return { ok: true, nodes: root, tags }
}

/**
 * The 1-based line and column of an offset (columns count UTF-16 code units, like editors).
 *
 * @example
 * lineColumn('a\nbc', 3) // { line: 2, column: 2 }
 */
export function lineColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1
  let lineStart = 0
  for (let index = source.indexOf('\n'); index !== -1 && index < offset; ) {
    line++
    lineStart = index + 1
    index = source.indexOf('\n', lineStart)
  }
  return { line, column: offset - lineStart + 1 }
}
