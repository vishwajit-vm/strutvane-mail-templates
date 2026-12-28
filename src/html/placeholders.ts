/**
 * Where template tags may stand in the HTML part (RFC-0036 §5): in text, or inside a quoted
 * attribute value. Never in a tag or attribute name (nor right after a `<`), an unquoted value or
 * `style`; an `html` variable never inside an attribute (`html_in_attribute`: its markup would
 * be escaped into the attribute at best); and an `href`/`src` with a placeholder must start with
 * a `url` variable or a literal that fixes where it points: `https://host/` (scheme, host and a
 * `/`, `?` or `#`), `mailto:`, `cid:` or `#`. A bare `https:` is not enough: the value after it
 * (`//evil.example/`) would choose the host.
 *
 * **Why check this, when the output is sanitised anyway?** The sanitiser keeps the output safe
 * whatever the values are; this check keeps the *template* meaningful: a value that could add an
 * attribute (`<a {{ x }}>`), or a link whose scheme a value decides (`href="{{ text }}"`), is a
 * template that only works until someone types the wrong thing. It is refused when saved.
 *
 * How: every tag of the parsed template becomes a private-use marker (`\uE000n\uE001` for a
 * variable, `\uE002n\uE001` for a section or comment tag), the marked text is tokenized like the
 * sanitiser does, and each start or end tag is inspected. Template sources may not contain
 * private-use characters (the input checks refuse them), so markers can't be forged.
 *
 * @module
 */
import { lineColumn, type TemplateNode, type TemplateProblem } from '../template/parse.ts'
import type { Variables } from '../variables.ts'
import { tokenize } from './tokenizer.ts'

/** A marker: kind character, index, end character. */
const MARKER = /([\uE000\uE002])([0-9]+)\uE001/g

/** Attributes whose value is a URL. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src'])

/**
 * Literal starts that fix where a URL attribute points, before its first placeholder: an http(s)
 * URL up to the end of its host, or a scheme whose target the template can't move elsewhere.
 */
const URL_START = /^(?:https?:\/\/[^/?#\s\uE000-\uE002]+[/?#]|mailto:|cid:|#)/i

interface Marked {
  readonly offset: number
  readonly variable: string | undefined
}

/**
 * Check where the tags of an HTML template stand.
 *
 * @example
 * checkPlaceholders(source, nodes, variables) // [] or problems with positions
 */
export function checkPlaceholders(
  source: string,
  nodes: readonly TemplateNode[],
  variables: Variables,
): TemplateProblem[] {
  const marks: Marked[] = []
  const mark = (offset: number, variable: string | undefined): string => {
    marks.push({ offset, variable })
    return `${variable === undefined ? '\uE002' : '\uE000'}${marks.length - 1}\uE001`
  }
  const serialize = (list: readonly TemplateNode[]): string =>
    list
      .map((node) => {
        switch (node.kind) {
          case 'text':
            return node.value
          case 'variable':
            return mark(node.offset, node.name)
          case 'comment':
            return mark(node.offset, undefined)
          default:
            return `${mark(node.offset, undefined)}${serialize(node.children)}${mark(node.offset, undefined)}`
        }
      })
      .join('')
  const marked = serialize(nodes)
  const problems: TemplateProblem[] = []
  const report = (index: number, code: string): void => {
    const at = marks[index]
    if (at !== undefined && problems.length < 20)
      problems.push({
        code,
        ...lineColumn(source, at.offset),
        ...(code === 'html_in_attribute' && at.variable !== undefined ? { name: at.variable } : {}),
      })
  }
  const firstMark = (text: string): number | undefined => {
    const match = new RegExp(MARKER.source).exec(text)
    return match === null ? undefined : Number(match[2])
  }
  // `<{{ name }}`: a value would decide whether (and which) tag starts here.
  for (const match of marked.matchAll(/<\/?([\uE000\uE002])([0-9]+)\uE001/g))
    report(Number(match[2]), 'placeholder_position')
  for (const token of tokenize(marked)) {
    if (token.type !== 'start' && token.type !== 'end') continue
    const inName = firstMark(token.name)
    if (inName !== undefined) {
      report(inName, 'placeholder_position')
      continue
    }
    if (token.type === 'end') continue
    for (const attribute of token.attrs) {
      const inAttributeName = firstMark(attribute.name)
      if (inAttributeName !== undefined) {
        report(inAttributeName, 'placeholder_position')
        continue
      }
      const all = [...attribute.value.matchAll(MARKER)]
      const first = all[0]
      if (first === undefined) continue
      const index = Number(first[2])
      if (!attribute.quoted || attribute.name === 'style') {
        report(index, 'placeholder_position')
        continue
      }
      const structural = all.find((match) => match[1] === '\uE002')
      if (structural !== undefined) {
        report(Number(structural[2]), 'placeholder_position')
        continue
      }
      const htmlMark = all.find((match) => {
        const name = marks[Number(match[2])]?.variable
        return name !== undefined && lookupKind(variables, name) === 'html'
      })
      if (htmlMark !== undefined) {
        report(Number(htmlMark[2]), 'html_in_attribute')
        continue
      }
      if (URL_ATTRIBUTES.has(attribute.name)) {
        const value = attribute.value.trimStart()
        if (URL_START.test(value)) continue
        const startsWithMark = value.startsWith(first[0])
        const variable = marks[index]?.variable
        const spec = variable === undefined ? undefined : lookupKind(variables, variable)
        if (!startsWithMark || spec !== 'url') report(index, 'url_placeholder')
      }
    }
  }
  return problems
}

/** The kind of a top-level variable or of a list field with that name. */
function lookupKind(variables: Variables, name: string): string | undefined {
  if (Object.hasOwn(variables, name)) return variables[name]?.kind
  for (const spec of Object.values(variables))
    if (spec.kind === 'list' && Object.hasOwn(spec.fields, name)) return spec.fields[name]?.kind
  return undefined
}
