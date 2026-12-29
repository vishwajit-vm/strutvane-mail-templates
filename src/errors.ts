/**
 * The mail-templates package's error codes, issue messages and its error class.
 *
 * Every problem the API answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code` and a hint that says how to fix it; a validation problem carries every
 * issue at once. Titles, hints, issue messages and query details are `mail-templates.*` catalog
 * keys (`src/messages.ts`), rendered in the request's locale: they never echo request input,
 * template text, rendered values, SQL or stack traces (an issue's `params` hold limits, positions
 * and names that passed our own identifier patterns only). The codes are registered with the
 * framework's error registry.
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'
import type { ErrorRegistry } from '@strutvane/framework/core'
import {
  englishText,
  MAIL_TEMPLATES_MESSAGES,
  MESSAGE_PREFIX,
  type MessageParams,
  TAG_PARAMS,
  type Translate,
} from './messages.ts'

/**
 * The stable problem codes (RFC-0036 §7).
 *
 * @example
 * const code: MailTemplatesErrorCode = 'mail_templates_not_found'
 */
export type MailTemplatesErrorCode =
  | 'mail_templates_invalid_config'
  | 'mail_templates_not_installed'
  | 'mail_templates_invalid_definition'
  | 'mail_templates_invalid_query'
  | 'mail_templates_validation_failed'
  | 'mail_templates_unauthenticated'
  | 'mail_templates_forbidden'
  | 'mail_templates_tenant_required'
  | 'mail_templates_not_found'
  | 'mail_templates_conflict'
  | 'mail_templates_rate_limited'
  | 'mail_templates_render_failed'
  | 'mail_templates_unavailable'

/** One problem: the HTTP status, and the English title and hint (from the catalog). */
export interface MailTemplatesProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/** The HTTP status of every code. */
const STATUS: Readonly<Record<MailTemplatesErrorCode, number>> = Object.freeze({
  mail_templates_invalid_config: 500,
  mail_templates_not_installed: 500,
  mail_templates_invalid_definition: 500,
  mail_templates_invalid_query: 400,
  mail_templates_validation_failed: 422,
  mail_templates_unauthenticated: 401,
  mail_templates_forbidden: 403,
  mail_templates_tenant_required: 403,
  mail_templates_not_found: 404,
  mail_templates_conflict: 409,
  mail_templates_rate_limited: 429,
  mail_templates_render_failed: 500,
  mail_templates_unavailable: 503,
})

/**
 * The catalog keys of a code's title and hint.
 *
 * @example
 * problemKey('mail_templates_not_found', 'title') // 'mail-templates.problem.mail_templates_not_found.title'
 */
export function problemKey(code: MailTemplatesErrorCode, part: 'title' | 'hint'): string {
  return `${MESSAGE_PREFIX}problem.${code}.${part}`
}

/**
 * The problem catalog: status, and the English title and hint (the texts live in
 * `src/messages.ts`; responses render them in the request's locale).
 *
 * @example
 * PROBLEMS.mail_templates_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<MailTemplatesErrorCode, MailTemplatesProblem>> =
  Object.freeze(
    Object.fromEntries(
      (Object.entries(STATUS) as [MailTemplatesErrorCode, number][]).map(([code, status]) => [
        code,
        Object.freeze({
          status,
          title: englishText(problemKey(code, 'title')),
          hint: englishText(problemKey(code, 'hint')),
        }),
      ]),
    ) as Record<MailTemplatesErrorCode, MailTemplatesProblem>,
  )

/**
 * Register the codes with the framework's error registry (`errors.register`, docs/17 §4), so
 * `node strut doctor` lists them and a code another package already owns fails loudly there.
 *
 * @example
 * registerMailTemplatesErrors(app.make(ErrorRegistryToken))
 */
export function registerMailTemplatesErrors(registry: ErrorRegistry): void {
  for (const [code, problem] of Object.entries(PROBLEMS) as [
    MailTemplatesErrorCode,
    MailTemplatesProblem,
  ][])
    if (registry.get(code) === undefined)
      registry.register({
        code,
        status: problem.status,
        title: problem.title,
        owner: '@strutvane/mail-templates',
      })
}

/** The field label each issue was made with (kept off the issue, so responses stay the contract shape). */
const ISSUE_ATTRIBUTES = new WeakMap<ValidationIssue, string>()

/** The catalog key of an issue code's message. */
function issueKey(code: string): string {
  const key = `${MESSAGE_PREFIX}issue.${code}`
  return Object.hasOwn(MAIL_TEMPLATES_MESSAGES, key) ? key : `${MESSAGE_PREFIX}issue.invalid`
}

/** The catalog key of a field label (an unknown label is shown as the identifier itself). */
function attributeText(attribute: string, t: Translate): string {
  const key = `${MESSAGE_PREFIX}attribute.${attribute}`
  return Object.hasOwn(MAIL_TEMPLATES_MESSAGES, key) ? t(key) : attribute
}

/** The parameters of an issue's message: its params, the label, and the tag delimiters. */
function issueParams(
  params: ValidationIssue['params'],
  attribute: string,
  t: Translate,
): MessageParams {
  return {
    ...TAG_PARAMS,
    ...(params as MessageParams | undefined),
    attribute: attributeText(attribute, t),
  }
}

/** The most issues one problem carries. */
export const MAX_ISSUES = 20

/**
 * One issue with its message from the catalog (English here; {@link localizeIssue} renders it
 * in the request's locale).
 *
 * @example
 * issue(['subject'], 'too_long', { max: 255 }, 'subject')
 */
export function issue(
  path: readonly (string | number)[],
  code: string,
  params: Readonly<Record<string, string | number>> = {},
  attribute = 'value',
): ValidationIssue {
  const made: ValidationIssue = {
    path: [...path],
    field: path.join('.'),
    code,
    ...(Object.keys(params).length === 0 ? {} : { params: { ...params } }),
    message: englishText(issueKey(code), issueParams(params, attribute, englishText)),
  }
  ISSUE_ATTRIBUTES.set(made, attribute)
  return made
}

/**
 * An issue with its message rendered by `t` (the request's locale, the app's wording).
 *
 * @example
 * error.issues.map((item) => localizeIssue(item, t))
 */
export function localizeIssue(item: ValidationIssue, t: Translate): ValidationIssue {
  const attribute = ISSUE_ATTRIBUTES.get(item) ?? 'value'
  return { ...item, message: t(issueKey(item.code), issueParams(item.params, attribute, t)) }
}

/** A detail the response renders from the catalog (`mail-templates.query.*`). */
export interface MailTemplatesDetail {
  readonly key: string
  readonly params?: MessageParams
}

/**
 * An error the package raises on purpose: a code, a fixed message, a hint and, for validation,
 * the issues.
 *
 * @example
 * throw new MailTemplatesError('mail_templates_validation_failed', { issues: [issue(['subject'], 'required')] })
 */
export class MailTemplatesError extends Error {
  /** The stable, lowercase code. */
  readonly code: MailTemplatesErrorCode
  /** How to fix it. */
  readonly hint: string
  /** The HTTP status this error answers with. */
  readonly status: number
  /** For `mail_templates_validation_failed`: every issue (at most {@link MAX_ISSUES}). */
  readonly issues: readonly ValidationIssue[]
  /** The detail a response shows, as a catalog key (the English `message` is for logs). */
  readonly detail: MailTemplatesDetail | undefined
  /** The catalog key of the hint a response shows (default: the code's). */
  readonly hintKey: string

  constructor(
    code: MailTemplatesErrorCode,
    options: {
      /** English, for logs and code callers; a response shows {@link detail} instead. */
      readonly message?: string
      readonly detail?: MailTemplatesDetail
      /** A catalog key: the hint for this case (its English text becomes {@link hint}). */
      readonly hintKey?: string
      readonly issues?: readonly ValidationIssue[]
      /** The error behind this one (kept for callers; never put into a response). */
      readonly cause?: unknown
    } = {},
  ) {
    const known = PROBLEMS[code]
    const detail =
      options.detail === undefined
        ? undefined
        : englishText(options.detail.key, options.detail.params)
    super(
      options.message ?? detail ?? known.title,
      options.cause === undefined ? {} : { cause: options.cause },
    )
    this.name = 'MailTemplatesError'
    this.code = code
    this.hintKey = options.hintKey ?? problemKey(code, 'hint')
    this.hint = englishText(this.hintKey)
    this.status = known.status
    this.issues = (options.issues ?? []).slice(0, MAX_ISSUES)
    this.detail = options.detail
  }
}

/**
 * Is `value` a {@link MailTemplatesError}?
 *
 * @example
 * if (isMailTemplatesError(error)) return problemFrom(error)
 */
export function isMailTemplatesError(value: unknown): value is MailTemplatesError {
  return value instanceof MailTemplatesError
}

/**
 * A validation error for a list of issues.
 *
 * @example
 * throw invalid([issue(['html'], 'too_large', { max: 100000 }, 'html')])
 */
export function invalid(issues: readonly ValidationIssue[]): MailTemplatesError {
  return new MailTemplatesError('mail_templates_validation_failed', { issues })
}

/**
 * Did the ORM refuse a statement because no tenant is active? Checked by name and code: the
 * framework has two `TenantRequiredError` classes (still on 0.5.8; RFC-0036 §10 gap 5).
 *
 * @example
 * if (isTenantRequired(error)) return problem('mail_templates_tenant_required')
 */
export function isTenantRequired(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return error.name === 'TenantRequiredError' || code === 'tenant_required'
}

/**
 * Did the database refuse a duplicate (the ORM's `UniqueViolationError`, or a driver error)?
 * Matched by name and code so both shapes count.
 *
 * @example
 * if (isUniqueViolation(error)) throw new MailTemplatesError('mail_templates_conflict')
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return (
    error.name === 'UniqueViolationError' ||
    code === 'unique_violation' ||
    code === '23505' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'ER_DUP_ENTRY'
  )
}
