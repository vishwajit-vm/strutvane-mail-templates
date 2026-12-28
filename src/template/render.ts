/**
 * The renderer: a walk over the parsed tree with checked data (RFC-0036 §4.3).
 *
 * - In the HTML part every value is HTML-escaped with the framework's `escapeHtml` (the same
 *   escaping as the framework's own mail templates); `html` values (markup made by code) are
 *   inserted as they are, and the caller sanitises the whole output afterwards.
 * - In the text part and the subject values are inserted as they are.
 * - Values are looked up in `Map`s of declared names only, so no template can reach a prototype.
 * - The output is bounded (`maxBytes`), and so is the work: one {@link RenderBudget} of node
 *   visits and list-item iterations, shared by every part of a mail, so neither a large output
 *   nor a loop that writes nothing can hold the event loop. {@link estimateSteps} gives the
 *   worst case of a template at save time, so a saved template never runs out of budget.
 *
 * @module
 */
import { escapeHtml } from '@strutvane/framework'
import type {
  CheckedData,
  CheckedValue,
  FieldVariable,
  ScalarValue,
  VariableSpec,
  Variables,
} from '../variables.ts'
import type { PartMode } from './check.ts'
import type { TemplateNode } from './parse.ts'

/**
 * Why a render failed. `variable` names a declared variable (never its value).
 *
 * @example
 * throw new RenderError('render_too_large')
 */
export class RenderError extends Error {
  readonly code: 'render_too_large' | 'unknown_variable' | 'invalid_value'
  readonly variable: string | undefined

  constructor(code: RenderError['code'], variable?: string) {
    super(
      code === 'render_too_large'
        ? 'The rendered part is too large.'
        : `The variable ${variable ?? '?'} can't be rendered here.`,
    )
    this.name = 'RenderError'
    this.code = code
    this.variable = variable
  }
}

/** How to render. */
export interface RenderOptions {
  readonly mode: PartMode
  /** The largest output, in UTF-8 bytes. */
  readonly maxBytes: number
  /**
   * Render every branch once (sections and inverted sections alike, lists with their first item):
   * the save-time check uses it so the sanitiser sees all of a template's markup, whatever the
   * sample values select.
   */
  readonly allBranches?: boolean
  /** The mail's shared budget (default: a fresh one for this part alone). */
  readonly budget?: RenderBudget
}

/**
 * The most steps one mail may take: every node visited and every list item iterated, across the
 * subject, HTML and text together (about a quarter of a second of work).
 */
export const MAX_RENDER_STEPS = 250_000

/**
 * Steps left for a mail. One budget is shared by the parts of one mail.
 *
 * @example
 * const budget = renderBudget()
 * renderNodes(subject, data, { mode: 'subject', maxBytes, budget })
 */
export interface RenderBudget {
  remaining: number
}

/**
 * A fresh budget.
 *
 * @example
 * renderBudget() // { remaining: MAX_RENDER_STEPS }
 */
export function renderBudget(steps: number = MAX_RENDER_STEPS): RenderBudget {
  return { remaining: steps }
}

/**
 * The most steps rendering `nodes` can take with lists of up to `maxListItems` items (the same
 * count {@link renderNodes} takes from its budget). Names resolve like the check does.
 *
 * @example
 * estimateSteps(nodes, variables, 200) // compare with MAX_RENDER_STEPS
 */
export function estimateSteps(
  nodes: readonly TemplateNode[],
  variables: Variables,
  maxListItems: number,
): number {
  const lookup = (scopes: readonly SpecScope[], name: string) => {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const found = scopes[index]?.get(name)
      if (found !== undefined) return found
    }
    return undefined
  }
  const cost = (list: readonly TemplateNode[], scopes: readonly SpecScope[]): number => {
    let total = 0
    for (const node of list) {
      total += 1
      if (node.kind !== 'section') continue
      const spec = lookup(scopes, node.name)
      if (spec !== undefined && spec.kind === 'list' && !node.inverted)
        total +=
          maxListItems *
          (1 + cost(node.children, [...scopes, new Map(Object.entries(spec.fields))]))
      else total += cost(node.children, scopes)
    }
    return total
  }
  return cost(nodes, [new Map(Object.entries(variables))])
}

type SpecScope = ReadonlyMap<string, VariableSpec | FieldVariable>

type Scope = ReadonlyMap<string, CheckedValue | ScalarValue>

/**
 * Render a parsed template.
 *
 * @throws RenderError when the output would exceed `maxBytes`, or a name is unknown or misused
 * (a template is always checked first, so this only happens for tampered input)
 * @example
 * renderNodes(parsed.nodes, data, { mode: 'html', maxBytes: 1_000_000 })
 */
export function renderNodes(
  nodes: readonly TemplateNode[],
  data: CheckedData,
  options: RenderOptions,
): string {
  const chunks: string[] = []
  let bytes = 0
  const emit = (text: string): void => {
    if (text === '') return
    bytes += Buffer.byteLength(text, 'utf8')
    if (bytes > options.maxBytes) throw new RenderError('render_too_large')
    chunks.push(text)
  }
  // One mutable stack of scopes (pushed per list item, popped after): no copy per item.
  const scopes: Scope[] = [data]
  const lookup = (name: string): CheckedValue | ScalarValue => {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const found = scopes[index]?.get(name)
      if (found !== undefined) return found
    }
    throw new RenderError('unknown_variable', name)
  }
  const budget = options.budget ?? renderBudget()
  const step = (): void => {
    budget.remaining--
    if (budget.remaining < 0) throw new RenderError('render_too_large')
  }
  const walk = (list: readonly TemplateNode[]): void => {
    for (const node of list) {
      step()
      if (node.kind === 'text') emit(node.value)
      else if (node.kind === 'variable') emit(valueText(lookup(node.name), node.name, options.mode))
      else if (node.kind === 'section') {
        const value = lookup(node.name)
        if (value.kind === 'boolean') {
          if (options.allBranches === true || value.value !== node.inverted) walk(node.children)
        } else if (value.kind === 'list') {
          if (node.inverted) {
            if (options.allBranches === true || value.items.length === 0) walk(node.children)
          } else {
            const items = options.allBranches === true ? value.items.slice(0, 1) : value.items
            for (const item of items) {
              step()
              scopes.push(item)
              try {
                walk(node.children)
              } finally {
                scopes.pop()
              }
            }
          }
        } else throw new RenderError('invalid_value', node.name)
      }
    }
  }
  walk(nodes)
  return chunks.join('')
}

function valueText(value: CheckedValue | ScalarValue, name: string, mode: PartMode): string {
  switch (value.kind) {
    case 'text':
    case 'number':
    case 'url':
      return mode === 'html' ? escapeHtml(value.value) : value.value
    case 'html':
      if (mode !== 'html') throw new RenderError('invalid_value', name)
      return value.value
    default:
      throw new RenderError('invalid_value', name)
  }
}
