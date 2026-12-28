/**
 * The static check of a parsed template against its declared variables (RFC-0036 §4.2): run when
 * a template is saved and when a definition is made, and again before every render of a stored
 * version (a variable may have been removed in a later release of the app).
 *
 * - a name must be declared in scope: the innermost list section's fields first, then the
 *   top-level variables (`unknown_variable`);
 * - `{{ name }}` may not name a list or a yes/no value (`section_only`);
 * - a section may only open on a list or a yes/no value (`not_a_section`);
 * - an `html` variable may only stand in the HTML part (`html_in_text`);
 * - a list section may not open inside another list section (`nested_list`): list fields are
 *   plain values, so it could only repeat a top-level list once per item, which multiplies the
 *   work of a render by the list's length per level;
 * - the subject may not repeat a list (`list_in_subject`): a subject is one short line, and a
 *   list long enough would make it too long to send. `{{^items}}` ("no items") is allowed.
 *
 * @module
 */
import type { FieldVariable, VariableSpec, Variables } from '../variables.ts'
import { lineColumn, type TemplateNode, type TemplateProblem } from './parse.ts'

/** Which part a template is: HTML escapes values; text and subject don't, and refuse `html`. */
export type PartMode = 'html' | 'text' | 'subject'

/** The most problems one check reports. */
export const MAX_PROBLEMS = 20

type Scope = ReadonlyMap<string, VariableSpec | FieldVariable>

/**
 * Check a parsed template; returns every problem found (at most {@link MAX_PROBLEMS}).
 *
 * @example
 * checkTemplate(nodes, source, { name: { kind: 'text', sample: 'Ada' } }, 'html') // []
 */
export function checkTemplate(
  nodes: readonly TemplateNode[],
  source: string,
  variables: Variables,
  mode: PartMode,
): TemplateProblem[] {
  const problems: TemplateProblem[] = []
  const top: Scope = new Map(Object.entries(variables))
  const report = (offset: number, code: string, name: string): void => {
    if (problems.length < MAX_PROBLEMS) problems.push({ code, name, ...lineColumn(source, offset) })
  }
  const lookup = (
    scopes: readonly Scope[],
    name: string,
  ): VariableSpec | FieldVariable | undefined => {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const found = scopes[index]?.get(name)
      if (found !== undefined) return found
    }
    return undefined
  }
  const walk = (list: readonly TemplateNode[], scopes: readonly Scope[], inList = false): void => {
    for (const node of list) {
      if (node.kind === 'variable') {
        const spec = lookup(scopes, node.name)
        if (spec === undefined) report(node.offset, 'unknown_variable', node.name)
        else if (spec.kind === 'list' || spec.kind === 'boolean')
          report(node.offset, 'section_only', node.name)
        else if (spec.kind === 'html' && mode !== 'html')
          report(node.offset, 'html_in_text', node.name)
      } else if (node.kind === 'section') {
        const spec = lookup(scopes, node.name)
        if (spec === undefined) {
          report(node.offset, 'unknown_variable', node.name)
          walk(node.children, scopes, inList)
        } else if (spec.kind === 'list') {
          if (!node.inverted && inList) report(node.offset, 'nested_list', node.name)
          if (!node.inverted && mode === 'subject')
            report(node.offset, 'list_in_subject', node.name)
          // Inverted list sections ("no items") see no item, so no fields come into scope.
          if (node.inverted) walk(node.children, scopes, inList)
          else walk(node.children, [...scopes, new Map(Object.entries(spec.fields))], true)
        } else if (spec.kind === 'boolean') walk(node.children, scopes, inList)
        else {
          report(node.offset, 'not_a_section', node.name)
          walk(node.children, scopes, inList)
        }
      }
    }
  }
  walk(nodes, [top])
  return problems
}
