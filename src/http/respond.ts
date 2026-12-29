/**
 * Response helpers: every answer is `no-store` with defensive headers, and problems follow
 * RFC 9457 with the package's stable codes and, for validation, every issue. Every text in a
 * problem comes from the `mail-templates.*` catalog through a {@link Translate}.
 *
 * @module
 */
import {
  localizeIssue,
  type MailTemplatesError,
  type MailTemplatesErrorCode,
  PROBLEMS,
  problemKey,
} from '../errors.ts'
import { englishText, type Translate } from '../messages.ts'

/** Headers on every answer. */
export const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
})

/**
 * A JSON answer (`application/problem+json` for errors).
 *
 * @example
 * json(200, { data: [] })
 */
export function json(status: number, value: unknown): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json; charset=utf-8'
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': type },
  })
}

/**
 * An RFC 9457 problem for a code: title and hint from the catalog, in the request's locale.
 *
 * @example
 * problem('mail_templates_not_found', t)
 */
export function problem(code: MailTemplatesErrorCode, t: Translate = englishText): Response {
  const known = PROBLEMS[code]
  return json(known.status, {
    type: 'about:blank',
    title: t(problemKey(code, 'title')),
    status: known.status,
    code,
    hint: t(problemKey(code, 'hint')),
  })
}

/**
 * The problem for a thrown {@link MailTemplatesError}: title, detail (when it has one), hint and
 * issues from the catalog, in the request's locale (`fieldErrors` too, keyed by field, for form
 * libraries). Its English `message` stays out of the answer: that is for logs.
 *
 * @example
 * problemFrom(new MailTemplatesError('mail_templates_conflict'), t)
 */
export function problemFrom(error: MailTemplatesError, t: Translate = englishText): Response {
  const issues = error.issues.map((item) => localizeIssue(item, t))
  const fieldErrors: Record<string, string[]> = Object.create(null) as Record<string, string[]>
  for (const item of issues) {
    const list = fieldErrors[item.field] ?? []
    list.push(item.message)
    fieldErrors[item.field] = list
  }
  return json(error.status, {
    type: 'about:blank',
    title: t(problemKey(error.code, 'title')),
    status: error.status,
    code: error.code,
    ...(error.detail === undefined ? {} : { detail: t(error.detail.key, error.detail.params) }),
    hint: t(error.hintKey),
    ...(issues.length === 0 ? {} : { issues, fieldErrors }),
  })
}
