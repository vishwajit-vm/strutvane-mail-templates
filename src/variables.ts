/**
 * The variables a template may use: their declared kinds, the TypeScript type of the data a
 * mailable passes, and the run-time check of that data (RFC-0036 §4.1).
 *
 * **Why declared variables?** A template written by a team admin can only name what the developer
 * offered, so a typo is caught when the template is saved (not when a customer gets a broken
 * mail), a template can't reach data it wasn't given, and preview and send-test can use samples
 * instead of real data.
 *
 * @module
 */
import { SafeHtml, trustedHtml } from '@strutvane/framework'

/** A text value, inserted escaped in HTML. */
export interface TextVariable {
  readonly kind: 'text'
  readonly description?: string
  readonly sample: string
}

/** A number (format money and dates in code, and pass them as `text`). */
export interface NumberVariable {
  readonly kind: 'number'
  readonly description?: string
  readonly sample: number
}

/** A yes/no value, used only to open a section. */
export interface BooleanVariable {
  readonly kind: 'boolean'
  readonly description?: string
  readonly sample: boolean
}

/** An absolute `https:`, `http:` or `mailto:` URL: the only kind that may start an `href`/`src`. */
export interface UrlVariable {
  readonly kind: 'url'
  readonly description?: string
  readonly sample: string
}

/**
 * Markup made by code (`html\`…\`` or `trustedHtml()`): inserted unescaped in the HTML part, still
 * sanitised. Never pass user input through `trustedHtml()`.
 */
export interface HtmlVariable {
  readonly kind: 'html'
  readonly description?: string
  /** Sample markup for preview (written by the developer). */
  readonly sample: string
}

/** A field of a list item. */
export type FieldVariable = TextVariable | NumberVariable | BooleanVariable | UrlVariable

/** A list of records, iterated with `{{#name}} … {{/name}}`. */
export interface ListVariable {
  readonly kind: 'list'
  readonly description?: string
  readonly fields: Readonly<Record<string, FieldVariable>>
  /** Sample items for preview; default: one item made of the fields' samples. */
  readonly sample?: readonly Readonly<Record<string, string | number | boolean>>[]
}

/** Any declared variable. */
export type VariableSpec =
  | TextVariable
  | NumberVariable
  | BooleanVariable
  | UrlVariable
  | HtmlVariable
  | ListVariable

/** The declared variables of a template. */
export type Variables = Readonly<Record<string, VariableSpec>>

/** The value type of one field kind. */
export type FieldValue<TSpec extends FieldVariable> = TSpec extends { readonly kind: 'number' }
  ? number | bigint
  : TSpec extends { readonly kind: 'boolean' }
    ? boolean
    : string

/** The value type of one variable kind. */
export type VariableValue<TSpec extends VariableSpec> = TSpec extends ListVariable
  ? readonly { readonly [K in keyof TSpec['fields']]: FieldValue<TSpec['fields'][K]> }[]
  : TSpec extends HtmlVariable
    ? SafeHtml
    : TSpec extends FieldVariable
      ? FieldValue<TSpec>
      : never

/**
 * The data a mailable passes for a set of variables: every declared name, with a value of its
 * kind.
 *
 * @example
 * type Data = TemplateDataOf<{ name: { kind: 'text'; sample: 'Ada' } }> // { readonly name: string }
 */
export type TemplateDataOf<TVariables extends Variables> = {
  readonly [K in keyof TVariables]: VariableValue<TVariables[K]>
}

/** A checked scalar value, ready to render. */
export type ScalarValue =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'number'; readonly value: string }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'url'; readonly value: string }
  | { readonly kind: 'html'; readonly value: string }

/** A checked value: a scalar, or a list of items (maps of field name → scalar). */
export type CheckedValue =
  | ScalarValue
  | { readonly kind: 'list'; readonly items: readonly ReadonlyMap<string, ScalarValue>[] }

/** Checked data: declared names only, in a `Map` (no prototype lookups during rendering). */
export type CheckedData = ReadonlyMap<string, CheckedValue>

/**
 * Why a value was refused (no value is ever quoted: it may be personal data).
 *
 * @example
 * const problem: ValueProblem = { variable: 'startUrl', expected: 'url' }
 */
export interface ValueProblem {
  readonly variable: string
  readonly expected: string
}

/** URL schemes a `url` value may have. */
export const URL_SCHEMES: ReadonlySet<string> = new Set(['https:', 'http:', 'mailto:'])

/** The longest URL value. */
export const MAX_URL_LENGTH = 2048

/** The most variables, list fields and sample items a definition may declare. */
export const MAX_VARIABLES = 50
export const MAX_FIELDS = 20
export const MAX_SAMPLE_ITEMS = 20

/**
 * Check a mailable's data against the declared variables. Only declared names are read (own
 * properties only); extra keys are ignored.
 *
 * @example
 * checkData({ name: { kind: 'text', sample: 'Ada' } }, { name: 'Grace' }, 200)
 */
export function checkData(
  variables: Variables,
  data: unknown,
  maxListItems: number,
):
  | { readonly ok: true; readonly data: CheckedData }
  | { readonly ok: false; readonly problem: ValueProblem } {
  const out = new Map<string, CheckedValue>()
  for (const [name, spec] of Object.entries(variables)) {
    const raw = ownValue(data, name)
    if (spec.kind === 'list') {
      if (!Array.isArray(raw) || raw.length > maxListItems)
        return refuse(name, `list of at most ${maxListItems} items`)
      const items: ReadonlyMap<string, ScalarValue>[] = []
      for (const item of raw as readonly unknown[]) {
        const fields = new Map<string, ScalarValue>()
        for (const [field, fieldSpec] of Object.entries(spec.fields)) {
          const value = scalar(fieldSpec.kind, ownValue(item, field))
          if (value === undefined) return refuse(`${name}.${field}`, fieldSpec.kind)
          fields.set(field, value)
        }
        items.push(fields)
      }
      out.set(name, { kind: 'list', items })
      continue
    }
    const value = scalar(spec.kind, raw)
    if (value === undefined) return refuse(name, spec.kind)
    out.set(name, value)
  }
  return { ok: true, data: out }
}

/**
 * The sample data of a set of variables (for preview, send-test and save-time checks).
 *
 * @example
 * sampleData({ name: { kind: 'text', sample: 'Ada' } }).get('name') // { kind: 'text', value: 'Ada' }
 */
export function sampleData(variables: Variables): CheckedData {
  return samples(variables, false)
}

/**
 * Sample data where every list has exactly one item made of its fields' samples, even when the
 * definition's own sample list is empty: the save-time check renders every branch with it, so
 * markup inside a list section is always seen by the sanitiser.
 *
 * @example
 * structuralData(variables)
 */
export function structuralData(variables: Variables): CheckedData {
  return samples(variables, true)
}

function samples(variables: Variables, structural: boolean): CheckedData {
  const raw: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const [name, spec] of Object.entries(variables)) {
    if (spec.kind === 'list') {
      const fieldSamples = Object.fromEntries(
        Object.entries(spec.fields).map(([field, f]) => [field, f.sample]),
      )
      raw[name] = structural || spec.sample === undefined ? [fieldSamples] : spec.sample
    } else raw[name] = spec.kind === 'html' ? trustedHtml(spec.sample) : spec.sample
  }
  const checked = checkData(variables, raw, Number.MAX_SAFE_INTEGER)
  // Samples are checked when the definition is made (definition.ts), so this can't fail.
  return checked.ok ? checked.data : new Map()
}

/**
 * Is `value` a valid value of a variable kind (used to check samples)?
 *
 * @example
 * isValueOfKind('url', 'https://example.com') // true
 */
export function isValueOfKind(kind: VariableSpec['kind'], value: unknown): boolean {
  if (kind === 'list') return false
  if (kind === 'html') return typeof value === 'string'
  return scalar(kind, value) !== undefined
}

function scalar(kind: VariableSpec['kind'], raw: unknown): ScalarValue | undefined {
  switch (kind) {
    case 'text':
      // A lone surrogate becomes U+FFFD: it has no meaning in a mail, and URL encoding refuses it.
      return typeof raw === 'string' ? { kind, value: raw.toWellFormed() } : undefined
    case 'number':
      if (typeof raw === 'bigint') return { kind, value: raw.toString() }
      return typeof raw === 'number' && Number.isFinite(raw)
        ? { kind, value: String(raw) }
        : undefined
    case 'boolean':
      return typeof raw === 'boolean' ? { kind, value: raw } : undefined
    case 'url': {
      const href = urlValue(raw)
      return href === undefined ? undefined : { kind, value: href }
    }
    case 'html':
      return raw instanceof SafeHtml ? { kind, value: raw.value } : undefined
    default:
      return undefined
  }
}

/**
 * The canonical form of a URL value, or `undefined` when it isn't an absolute URL of an allowed
 * scheme (parsed with WHATWG `URL`, so `java\tscript:` and friends never pass).
 *
 * @example
 * urlValue('https://example.com/a b') // 'https://example.com/a%20b'
 */
export function urlValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (!URL_SCHEMES.has(url.protocol)) return undefined
  if (url.protocol !== 'mailto:' && url.hostname === '') return undefined
  return url.href
}

function ownValue(record: unknown, name: string): unknown {
  if (typeof record !== 'object' || record === null) return undefined
  return Object.hasOwn(record, name)
    ? (record as Readonly<Record<string, unknown>>)[name]
    : undefined
}

function refuse(
  variable: string,
  expected: string,
): { readonly ok: false; readonly problem: ValueProblem } {
  return { ok: false, problem: { variable, expected } }
}
