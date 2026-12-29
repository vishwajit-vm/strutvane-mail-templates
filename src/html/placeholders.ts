/**
 * Where template tags may stand in the HTML part (RFC-0036 §5): in text, or inside a quoted
 * attribute value. Never in a tag or attribute name (nor right after a `<`), an unquoted value or
 * `style`; an `html` variable never inside an attribute (`html_in_attribute`: its markup would
 * be escaped into the attribute at best); and an `href`/`src` with a placeholder must start with
 * a `url` variable or a literal that fixes where it points: `https://host/` (scheme, host and a
 * `/`, `?` or `#`; `http://host/` only with the app's `allowHttp`), `mailto:`, `cid:` or `#`. A bare `https:` is not enough: the value after it
 * (`//evil.example/`) would choose the host.
 *
 * **Values inside a link are URL components.** Every variable in an `href`/`src`, except a `url`
 * variable that starts the value, is collected into `encode`: the renderer percent-encodes its
 * value, so it fills a path segment or a query value but can't add a `?`, `&`, `#` or `/` that
 * changes the link (`mailto:{{ email }}` can't grow a `?bcc=`). A whole link from data is a `url`
 * variable at the start.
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
import type { FieldVariable, VariableSpec, Variables } from '../variables.ts'
import { decodeAttribute } from './entities.ts'
import { tokenize } from './tokenizer.ts'

/** A marker: kind character, index, end character. */
const MARKER = /([\uE000\uE002])([0-9]+)\uE001/g

/** Attributes whose value is a URL. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src'])

/**
 * Literal starts that fix where a URL attribute points, before its first placeholder: an https
 * URL (or, with the app's `allowHttp`, an http one) up to the end of its host, or a scheme whose
 * target the template can't move elsewhere.
 */
const URL_START = /^(?:https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?[/?#]|mailto:|cid:|#)/i
const URL_START_WITH_HTTP = /^(?:https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?[/?#]|mailto:|cid:|#)/i

interface Marked {
  readonly offset: number
  readonly variable: string | undefined
  /** The variable's kind where it stands (the innermost list's fields first), if declared. */
  readonly kind: string | undefined
}

type Scope = ReadonlyMap<string, VariableSpec | FieldVariable>

/**
 * Check where the tags of an HTML template stand. The offsets of variable tags whose values must
 * be percent-encoded (see the module docs) are added to `encode` when it is given.
 *
 * @example
 * const encode = new Set<number>()
 * checkPlaceholders(source, nodes, variables, encode, false) // [] or problems with positions
 */
export function checkPlaceholders(
  source: string,
  nodes: readonly TemplateNode[],
  variables: Variables,
  encode?: Set<number>,
  allowHttp = false,
): TemplateProblem[] {
  const urlStart = allowHttp ? URL_START_WITH_HTTP : URL_START
  const marks: Marked[] = []
  const mark = (offset: number, variable: string | undefined, kind?: string): string => {
    marks.push({ offset, variable, kind })
    return `${variable === undefined ? '\uE002' : '\uE000'}${marks.length - 1}\uE001`
  }
  // Names resolve like the check and the renderer do: the innermost list item's fields first.
  const lookup = (scopes: readonly Scope[], name: string): string | undefined => {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const found = scopes[index]?.get(name)
      if (found !== undefined) return found.kind
    }
    return undefined
  }
  const serialize = (list: readonly TemplateNode[], scopes: readonly Scope[]): string =>
    list
      .map((node) => {
        switch (node.kind) {
          case 'text':
            return node.value
          case 'variable':
            return mark(node.offset, node.name, lookup(scopes, node.name))
          case 'comment':
            return mark(node.offset, undefined)
          default: {
            const spec = scopes.reduceRight<VariableSpec | FieldVariable | undefined>(
              (found, scope) => found ?? scope.get(node.name),
              undefined,
            )
            const inner =
              spec !== undefined && spec.kind === 'list' && !node.inverted
                ? [...scopes, new Map(Object.entries(spec.fields))]
                : scopes
            return `${mark(node.offset, undefined)}${serialize(node.children, inner)}${mark(node.offset, undefined)}`
          }
        }
      })
      .join('')
  const marked = serialize(nodes, [new Map(Object.entries(variables))])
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
      const htmlMark = all.find((match) => marks[Number(match[2])]?.kind === 'html')
      if (htmlMark !== undefined) {
        report(Number(htmlMark[2]), 'html_in_attribute')
        continue
      }
      if (URL_ATTRIBUTES.has(attribute.name)) {
        // Read the value as the sanitiser and browsers will: references decoded (`&#64;` is `@`,
        // `&#47;` is `/`), tabs and newlines removed. The markers are private-use characters, so
        // decoding leaves them intact; an unknown named reference refuses the link.
        const decoded = decodeAttribute(attribute.value)
        const value = decoded?.replace(/[\t\n\r]/g, '').trimStart()
        if (value === undefined) {
          report(index, 'url_placeholder')
          continue
        }
        const urlAtStart = value.startsWith(first[0]) && marks[index]?.kind === 'url'
        if (!urlStart.test(value) && !urlAtStart) {
          report(index, 'url_placeholder')
          continue
        }
        for (const match of all) {
          const at = marks[Number(match[2])]
          if (at === undefined || (urlAtStart && match === first)) continue
          encode?.add(at.offset)
        }
      }
    }
  }
  return problems
}
