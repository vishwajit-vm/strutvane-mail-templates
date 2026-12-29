/**
 * `defineMailTemplate()`: a transactional mail declared in code (RFC-0036 §4.1): its key, a
 * description for the admin, the variables it offers (with sample values) and a default subject,
 * HTML and text per locale.
 *
 * The definition is checked when it is made: the key, every variable and sample, and every
 * default part through the same rules a team's version must pass (`compose.ts`). A broken default
 * stops the app at boot with a message naming the template, the locale and the part, instead of
 * failing for the first customer.
 *
 * @module
 */
import {
  type CompiledTemplate,
  compileParts,
  type PartLimits,
  type TemplateParts,
} from './compose.ts'
import { MailTemplatesError } from './errors.ts'
import { isLocale, isTemplateKey, isVariableName } from './names.ts'
import {
  isValueOfKind,
  MAX_FIELDS,
  MAX_SAMPLE_ITEMS,
  MAX_VARIABLES,
  type VariableSpec,
  type Variables,
} from './variables.ts'

/**
 * What {@link defineMailTemplate} takes.
 *
 * @example
 * const input: MailTemplateInput<{ name: { kind: 'text'; sample: string } }> = {
 *   key: 'account.welcome', variables: { name: { kind: 'text', sample: 'Ada' } },
 *   defaults: { en: { subject: 'Welcome, {{ name }}', html: '<p>Hi {{ name }}</p>' } },
 * }
 */
export interface MailTemplateInput<TVariables extends Variables> {
  readonly key: string
  readonly description?: string
  readonly variables: TVariables
  /** A default per locale (`en`, `pt-BR`); the app's fallback locale must be among them. */
  readonly defaults: Readonly<Record<string, TemplateParts>>
}

/**
 * A checked definition. Pass it to `mailTemplates().register()` so teams may edit it, and to a
 * `TemplatedMailable` to send it.
 *
 * @example
 * welcome.key // 'account.welcome'
 */
export interface MailTemplateDefinition<TVariables extends Variables = Variables> {
  readonly key: string
  readonly description: string
  readonly variables: TVariables
  /** The checked defaults by locale. */
  readonly defaults: ReadonlyMap<string, CompiledTemplate>
}

/**
 * The limits defaults are checked with: the largest the settings allow (`http:` included). Each
 * app checks its registered defaults again with its own settings (`MailTemplateService.register`).
 */
export const DEFINITION_LIMITS: PartLimits = Object.freeze({
  maxTemplateBytes: 1_000_000,
  maxRenderedBytes: 10_000_000,
  allowHttp: true,
})

/** The longest description, in code points. */
export const MAX_DESCRIPTION = 200

/**
 * Declare a mail template (see the module docs).
 *
 * @throws MailTemplatesError `mail_templates_invalid_definition`, naming what to fix
 * @example
 * export const welcome = defineMailTemplate({
 *   key: 'account.welcome',
 *   description: 'Sent once, right after sign-up',
 *   variables: { name: { kind: 'text', sample: 'Ada' } },
 *   defaults: { en: { subject: 'Welcome, {{ name }}', html: '<p>Hi {{ name }}</p>', text: 'Hi {{ name }}' } },
 * })
 */
export function defineMailTemplate<const TVariables extends Variables>(
  input: MailTemplateInput<TVariables>,
): MailTemplateDefinition<TVariables> {
  const key: unknown = input.key
  if (!isTemplateKey(key))
    throw definitionError(
      '(key)',
      'the key must be dotted lowercase words such as account.welcome (at most 5 segments, 150 characters, not "history")',
    )
  const description = input.description ?? ''
  if (typeof description !== 'string' || [...description].length > MAX_DESCRIPTION)
    throw definitionError(
      key,
      `the description must be text of at most ${MAX_DESCRIPTION} characters`,
    )
  checkVariables(key, input.variables)
  const entries = Object.entries(input.defaults)
  if (entries.length === 0) throw definitionError(key, 'it needs a default for at least one locale')
  const defaults = new Map<string, CompiledTemplate>()
  for (const [locale, parts] of entries) {
    if (!isLocale(locale))
      throw definitionError(
        key,
        `"${String(locale).slice(0, 20)}" is not a locale such as en or pt-BR`,
      )
    const result = compileParts(input.variables, parts, DEFINITION_LIMITS)
    if (!result.ok) {
      const first = result.issues[0]
      throw definitionError(
        key,
        `the ${locale} default: ${first === undefined ? 'invalid' : `${first.field || 'template'}: ${first.message}`}`,
      )
    }
    defaults.set(locale, result.template)
  }
  return Object.freeze({ key, description, variables: input.variables, defaults })
}

function checkVariables(key: string, variables: unknown): void {
  if (typeof variables !== 'object' || variables === null || Array.isArray(variables))
    throw definitionError(key, 'variables must be an object of names')
  const entries = Object.entries(variables as Readonly<Record<string, unknown>>)
  if (entries.length > MAX_VARIABLES)
    throw definitionError(key, `it may declare at most ${MAX_VARIABLES} variables`)
  for (const [name, spec] of entries) {
    if (!isVariableName(name))
      throw definitionError(
        key,
        `"${String(name).slice(0, 64)}" is not a variable name (a letter, then letters, digits or _)`,
      )
    checkSpec(key, name, spec, true)
  }
}

function checkSpec(key: string, name: string, raw: unknown, top: boolean): void {
  if (typeof raw !== 'object' || raw === null)
    throw definitionError(key, `${name} must be an object with a kind`)
  const spec = raw as Partial<VariableSpec> & {
    readonly fields?: unknown
    readonly sample?: unknown
  }
  const kinds = top
    ? ['text', 'number', 'boolean', 'url', 'html', 'list']
    : ['text', 'number', 'boolean', 'url']
  if (typeof spec.kind !== 'string' || !kinds.includes(spec.kind))
    throw definitionError(key, `${name} must have a kind: ${kinds.join(', ')}`)
  if (
    spec.description !== undefined &&
    (typeof spec.description !== 'string' || [...spec.description].length > MAX_DESCRIPTION)
  )
    throw definitionError(
      key,
      `${name}: the description must be text of at most ${MAX_DESCRIPTION} characters`,
    )
  if (spec.kind !== 'list') {
    if (!isValueOfKind(spec.kind, spec.sample, true))
      throw definitionError(key, `${name} needs a sample of its kind (${spec.kind})`)
    return
  }
  const fields = spec.fields
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields))
    throw definitionError(key, `${name} (a list) needs fields`)
  const fieldEntries = Object.entries(fields as Readonly<Record<string, unknown>>)
  if (fieldEntries.length === 0 || fieldEntries.length > MAX_FIELDS)
    throw definitionError(key, `${name} (a list) needs 1 to ${MAX_FIELDS} fields`)
  for (const [field, fieldSpec] of fieldEntries) {
    if (!isVariableName(field))
      throw definitionError(key, `${name}: "${String(field).slice(0, 64)}" is not a field name`)
    checkSpec(key, `${name}.${field}`, fieldSpec, false)
  }
  if (spec.sample === undefined) return
  if (!Array.isArray(spec.sample) || spec.sample.length > MAX_SAMPLE_ITEMS)
    throw definitionError(
      key,
      `${name}: the sample must be a list of at most ${MAX_SAMPLE_ITEMS} items`,
    )
  for (const item of spec.sample as readonly unknown[]) {
    for (const [field, fieldSpec] of fieldEntries) {
      const kind = (fieldSpec as { readonly kind: VariableSpec['kind'] }).kind
      const value =
        typeof item === 'object' && item !== null && Object.hasOwn(item, field)
          ? (item as Readonly<Record<string, unknown>>)[field]
          : undefined
      if (!isValueOfKind(kind, value, true))
        throw definitionError(key, `${name}: every sample item needs ${field} of kind ${kind}`)
    }
  }
}

function definitionError(key: string, problem: string): MailTemplatesError {
  return new MailTemplatesError('mail_templates_invalid_definition', {
    message: `Mail template ${key}: ${problem}.`,
  })
}
