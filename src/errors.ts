/**
 * The mail-templates package's error codes, issue messages and its error class.
 *
 * Every problem the API answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code` and a hint that says how to fix it; a validation problem carries every
 * issue at once. Titles, hints and issue messages come from the fixed catalogs below: they never
 * echo request input, template text, rendered values, SQL or stack traces (an issue's `params`
 * hold limits, positions and names that passed our own identifier patterns only).
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'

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

/** One catalog entry: the HTTP status, the title and how to fix it. */
export interface MailTemplatesProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/**
 * The problem catalog.
 *
 * @example
 * PROBLEMS.mail_templates_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<MailTemplatesErrorCode, MailTemplatesProblem>> =
  Object.freeze({
    mail_templates_invalid_config: {
      status: 500,
      title: 'Mail templates are misconfigured',
      hint: 'Fix the setting named in the message in config/mail-templates.ts.',
    },
    mail_templates_not_installed: {
      status: 500,
      title: 'Mail templates are not installed',
      hint: 'List MailTemplatesServiceProvider in bootstrap/providers.ts (node strut install:mail-templates does it).',
    },
    mail_templates_invalid_definition: {
      status: 500,
      title: 'A mail template definition is invalid',
      hint: 'Fix the definition named in the message (its key, variables or a default part).',
    },
    mail_templates_invalid_query: {
      status: 400,
      title: 'Invalid query parameter',
      hint: 'Use only the documented parameters, each once, with the documented values.',
    },
    mail_templates_validation_failed: {
      status: 422,
      title: 'The mail template request is invalid',
      hint: 'Fix every issue listed in issues.',
    },
    mail_templates_unauthenticated: {
      status: 401,
      title: 'Sign in to manage mail templates',
      hint: 'Send the request as a signed-in user.',
    },
    mail_templates_forbidden: {
      status: 403,
      title: 'Not allowed',
      hint: 'Ask for the permission in app/policies/mail-template.policy.ts.',
    },
    mail_templates_tenant_required: {
      status: 403,
      title: 'Mail templates are kept per team',
      hint: 'Send the request as a member of a team (tenant).',
    },
    mail_templates_not_found: {
      status: 404,
      title: 'Not found',
      hint: 'It does not exist, or you may not view it.',
    },
    mail_templates_conflict: {
      status: 409,
      title: 'The template changed meanwhile',
      hint: 'Load the latest version, apply your change to it and save again.',
    },
    mail_templates_rate_limited: {
      status: 429,
      title: 'Too many test mails',
      hint: 'Wait a minute before sending another test mail.',
    },
    mail_templates_render_failed: {
      status: 500,
      title: 'The mail could not be rendered',
      hint: 'Pass a value of the declared kind for every variable of the template (the message names the variable).',
    },
    mail_templates_unavailable: {
      status: 503,
      title: 'Mail templates are not available',
      hint: 'Run node strut migrate to create the mail template tables; the app log (module mail-templates) has the details.',
    },
  })

/**
 * Issue codes and their messages (`:attribute` is the field's label; `:max`, `:line`, `:column`,
 * `:name` and `:item` are limits, positions and identifiers of ours).
 *
 * @example
 * ISSUE_MESSAGES.too_long // 'The :attribute may have at most :max characters.'
 */
export const ISSUE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  required: 'The :attribute is required.',
  invalid_type: 'The :attribute has the wrong type.',
  unknown_key: 'This field is not accepted.',
  empty: 'The :attribute is empty.',
  too_long: 'The :attribute may have at most :max characters.',
  too_large: 'The :attribute may have at most :max bytes.',
  invalid_characters: 'The :attribute contains control, invisible or private-use characters.',
  out_of_range: 'The :attribute must be a whole number from :min to :max.',
  invalid_email: 'The :attribute must be one plain email address.',
  invalid_cursor: 'The cursor must be the next_cursor of a previous page.',
  unknown_version: 'This version does not exist.',
  mixed_body: 'Give either a version or template parts, not both.',
  unclosed_tag: 'A {{ at line :line, column :column is never closed with }}.',
  invalid_tag:
    'The tag at line :line, column :column is not allowed. Use {{ name }}, {{#name}}, {{^name}}, {{/name}}, {{! comment }}, or @{{ for a literal {{.',
  unknown_variable:
    'The variable :name (line :line, column :column) is not declared for this mail.',
  section_only:
    'The variable :name (line :line, column :column) is a list or a yes/no value: use it as {{#:name}}…{{/:name}}.',
  not_a_section:
    'The variable :name (line :line, column :column) is not a list or a yes/no value, so it cannot open a section.',
  nested_list:
    'The list :name (line :line, column :column) opens inside another list; lists cannot be nested.',
  list_in_subject:
    'The list :name (line :line, column :column) cannot repeat in the subject; use it in the HTML or text part.',
  html_in_attribute:
    'The variable :name (line :line, column :column) holds HTML and cannot stand inside an attribute.',
  html_in_text:
    'The variable :name (line :line, column :column) holds HTML and can only be used in the HTML part.',
  unclosed_section: 'The section :name opened at line :line, column :column is never closed.',
  mismatched_section:
    'The closing tag at line :line, column :column does not close the open section :name.',
  unexpected_close: 'The closing tag at line :line, column :column has no open section.',
  too_deep: 'Sections may be nested at most :max deep (line :line, column :column).',
  too_many_tags: 'A part may have at most :max tags.',
  placeholder_position:
    'The tag at line :line, column :column stands inside an HTML tag; placeholders may only stand in text or in a quoted attribute value.',
  url_placeholder:
    'The link at line :line, column :column must start with a full https:// or http:// address (scheme, host and a /, ? or #), mailto:, cid:, # or a url variable.',
  unsafe_html: 'The HTML contains :item, which is not allowed and would be removed.',
  render_too_large: 'The rendered :attribute would be larger than :max bytes.',
  too_much_work:
    'The :attribute repeats too much markup per list item: with :max items a mail would take too long to render. Move markup out of the list sections or shorten them.',
  too_large_with_lists:
    'The :attribute repeats too much text per list item: with :max items its own text alone would be larger than :bytes bytes. Move text out of the list sections or shorten them.',
  subject_too_long: 'The rendered subject may have at most :max characters.',
})

/** The most issues one problem carries. */
export const MAX_ISSUES = 20

/**
 * One issue with its message from the catalog.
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
  let message = ISSUE_MESSAGES[code] ?? 'The :attribute is invalid.'
  for (const [name, value] of Object.entries({ attribute, ...params }))
    message = message.replaceAll(`:${name}`, String(value))
  return {
    path: [...path],
    field: path.join('.'),
    code,
    ...(Object.keys(params).length === 0 ? {} : { params: { ...params } }),
    message,
  }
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

  constructor(
    code: MailTemplatesErrorCode,
    options: {
      readonly message?: string
      readonly hint?: string
      readonly issues?: readonly ValidationIssue[]
      /** The error behind this one (kept for callers; never put into a response). */
      readonly cause?: unknown
    } = {},
  ) {
    const known = PROBLEMS[code]
    super(
      options.message ?? known.title,
      options.cause === undefined ? {} : { cause: options.cause },
    )
    this.name = 'MailTemplatesError'
    this.code = code
    this.hint = options.hint ?? known.hint
    this.status = known.status
    this.issues = (options.issues ?? []).slice(0, MAX_ISSUES)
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
