/**
 * The checks of request bodies (and of the same inputs from app code): exact key lists, types
 * and ranges, every issue at once. An unknown key, including `__proto__`, `tenant_id`,
 * `author_id` or `version`, is the issue `unknown_key`: nothing a client sends reaches a row
 * unless it is listed here.
 *
 * @module
 */
import { isValidAddress } from '@strutvane/framework'
import type { ValidationIssue } from '@strutvane/framework/contracts'
import { invalid, issue } from './errors.ts'
import { FORBIDDEN_NAMES, VERSION_NUMBER } from './names.ts'

/**
 * A checked save: the parts (checked later against the template's variables), the version the
 * editor started from, and whether to publish at once.
 *
 * @example
 * const save: SaveInput = { parts: { subject: 'Hi', html: '<p>Hi</p>' }, baseVersion: 2, publish: false }
 */
export interface SaveInput {
  readonly parts: Readonly<Record<string, unknown>>
  readonly baseVersion: number | undefined
  readonly publish: boolean
}

/** What a preview renders: a stored version, draft parts, or (neither) the current wording. */
export type PreviewInput =
  | { readonly kind: 'current' }
  | { readonly kind: 'version'; readonly version: number }
  | { readonly kind: 'parts'; readonly parts: Readonly<Record<string, unknown>> }

/**
 * A checked test send.
 *
 * @example
 * const test: TestInput = { to: 'ada@example.com', version: undefined }
 */
export interface TestInput {
  readonly to: string
  readonly version: number | undefined
}

/** The longest address a test mail may go to. */
export const MAX_ADDRESS = 254

/**
 * Check a save body: `{ subject, html, text?, baseVersion?, publish? }`.
 *
 * @throws MailTemplatesError `mail_templates_validation_failed`
 * @example
 * checkSave({ subject: 'Hi', html: '<p>Hi</p>' })
 */
export function checkSave(body: unknown): SaveInput {
  const record = object(body)
  const issues = unknown(record, ['subject', 'html', 'text', 'baseVersion', 'publish'])
  const baseVersion = optionalVersion(record['baseVersion'], 'baseVersion', issues, true)
  const publish = record['publish']
  if (publish !== undefined && typeof publish !== 'boolean')
    issues.push(issue(['publish'], 'invalid_type', {}, 'publish'))
  if (issues.length > 0) throw invalid(issues)
  return {
    parts: { subject: record['subject'], html: record['html'], text: record['text'] },
    baseVersion,
    publish: publish === true,
  }
}

/**
 * Check a publish body: `{ version }`.
 *
 * @throws MailTemplatesError `mail_templates_validation_failed`
 * @example
 * checkPublish({ version: 3 }) // 3
 */
export function checkPublish(body: unknown): number {
  const record = object(body)
  const issues = unknown(record, ['version'])
  const version = optionalVersion(record['version'], 'version', issues, false)
  if (version === undefined && issues.length === 0)
    issues.push(issue(['version'], 'required', {}, 'version'))
  if (issues.length > 0 || version === undefined) throw invalid(issues)
  return version
}

/**
 * Check a body that must be empty (`{}` or no body).
 *
 * @throws MailTemplatesError `mail_templates_validation_failed`
 * @example
 * checkEmpty({})
 */
export function checkEmpty(body: unknown): void {
  if (body === undefined || body === null) return
  const issues = unknown(object(body), [])
  if (issues.length > 0) throw invalid(issues)
}

/**
 * Check a preview body: `{}`, `{ version }` or `{ subject, html, text? }`.
 *
 * @throws MailTemplatesError `mail_templates_validation_failed`
 * @example
 * checkPreview({ version: 2 }) // { kind: 'version', version: 2 }
 */
export function checkPreview(body: unknown): PreviewInput {
  const record = body === undefined || body === null ? {} : object(body)
  const issues = unknown(record, ['version', 'subject', 'html', 'text'])
  const version = optionalVersion(record['version'], 'version', issues, false)
  const hasParts = ['subject', 'html', 'text'].some((key) => Object.hasOwn(record, key))
  if (version !== undefined && hasParts) issues.push(issue([], 'mixed_body', {}, 'body'))
  if (issues.length > 0) throw invalid(issues)
  if (version !== undefined) return { kind: 'version', version }
  if (hasParts)
    return {
      kind: 'parts',
      parts: { subject: record['subject'], html: record['html'], text: record['text'] },
    }
  return { kind: 'current' }
}

/**
 * Check a test-send body: `{ to, version? }`. `to` is one plain address (the framework's strict
 * rules: no display name, no list, no line breaks).
 *
 * @throws MailTemplatesError `mail_templates_validation_failed`
 * @example
 * checkTest({ to: 'ada@example.com' })
 */
export function checkTest(body: unknown): TestInput {
  const record = object(body)
  const issues = unknown(record, ['to', 'version'])
  const raw = record['to']
  const to =
    typeof raw === 'string' && raw.length <= MAX_ADDRESS ? normalizeAddress(raw) : undefined
  if (raw === undefined) issues.push(issue(['to'], 'required', {}, 'to'))
  else if (to === undefined) issues.push(issue(['to'], 'invalid_email', {}, 'to'))
  const version = optionalVersion(record['version'], 'version', issues, false)
  if (issues.length > 0 || to === undefined) throw invalid(issues)
  return { to, version }
}

/**
 * One plain address with its domain lower-cased and in punycode (`Ada@Exämple.COM` →
 * `Ada@xn--exmple-cua.com`), or `undefined` when it isn't one. The policy, the mailer and the
 * answer all see this form, so a policy comparing strings can't be passed by case or Unicode.
 */
function normalizeAddress(value: string): string | undefined {
  // A quoted local part ("a b"@x) is one more spelling of a mailbox the per-recipient limit
  // would have to fold; a test recipient never needs one.
  if (value.includes('"') || !isValidAddress(value)) return undefined
  const at = value.lastIndexOf('@')
  if (at <= 0) return undefined
  let domain: string
  try {
    domain = new URL(`http://${value.slice(at + 1)}`).hostname
  } catch {
    return undefined
  }
  const normalized = `${value.slice(0, at)}@${domain}`
  return isValidAddress(normalized) ? normalized : undefined
}

function object(body: unknown): Readonly<Record<string, unknown>> {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw invalid([issue([], 'invalid_type', {}, 'body')])
  return body as Readonly<Record<string, unknown>>
}

/**
 * A request key safe to echo back in an issue: an identifier of at most 64 characters, and not
 * a prototype name (a client that sets form errors by path must not get `__proto__`).
 */
const ECHOABLE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

function unknown(
  record: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const key of Object.keys(record))
    if (!allowed.includes(key))
      // Only a key that looks like a field name is echoed; anything else is reported without it.
      issues.push(
        issue(ECHOABLE_KEY.test(key) && !FORBIDDEN_NAMES.has(key) ? [key] : [], 'unknown_key'),
      )
  return issues
}

function optionalVersion(
  value: unknown,
  name: string,
  issues: ValidationIssue[],
  allowZero: boolean,
): number | undefined {
  if (value === undefined) return undefined
  if (allowZero && value === 0) return 0
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    !VERSION_NUMBER.test(String(value))
  ) {
    issues.push(issue([name], 'out_of_range', { min: allowZero ? 0 : 1, max: 9_999_999 }, name))
    return undefined
  }
  return value
}
