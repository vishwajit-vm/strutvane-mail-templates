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

/** Where problem `type` URIs live: the framework's default base (RFC-0003, `toProblem`). */
const PROBLEM_TYPE_BASE = 'https://strutvane.dev/errors/'

/**
 * The problem `type` for a code, spelled the way the framework's `toProblem` spells it (the code
 * lowercased with `_` → `-`, under {@link PROBLEM_TYPE_BASE}), so a client that branches on
 * `type` sees one scheme for framework and add-on errors (acceptance A-03). Kept here rather than
 * calling `toProblem` because these answers are rendered from the package's own catalog; a test
 * checks every code against `toProblem` so the two can't drift.
 *
 * @example
 * problemType('mail_templates_not_found') // 'https://strutvane.dev/errors/mail-templates-not-found'
 */
export function problemType(code: MailTemplatesErrorCode): string {
  return `${PROBLEM_TYPE_BASE}${code.replaceAll('_', '-')}`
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
    type: problemType(code),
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
    type: problemType(error.code),
    title: t(problemKey(error.code, 'title')),
    status: error.status,
    code: error.code,
    ...(error.detail === undefined ? {} : { detail: t(error.detail.key, error.detail.params) }),
    hint: t(error.hintKey),
    ...(issues.length === 0 ? {} : { issues, fieldErrors }),
  })
}
