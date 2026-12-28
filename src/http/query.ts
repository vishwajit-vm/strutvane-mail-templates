/**
 * The strict query-string parsers. Every parameter has one documented shape, and anything else is
 * a `400 mail_templates_invalid_query`: an unknown parameter, the same parameter twice, a limit
 * out of range, a malformed cursor, key or locale. A typo must never silently widen a query.
 *
 * @module
 */
import { MailTemplatesError } from '../errors.ts'
import { isLocale, isTemplateKey, ROW_ID, VERSION_NUMBER } from '../names.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../service.ts'

/**
 * A parsed history query.
 *
 * @example
 * const query: HistoryParams = { key: 'account.welcome', locale: undefined, published: false, cursor: undefined, limit: 25 }
 */
export interface HistoryParams {
  readonly key: string | undefined
  readonly locale: string | undefined
  readonly published: boolean
  readonly cursor: string | undefined
  readonly limit: number
}

/**
 * Parse `GET <path>/history?key=&locale=&published=true&cursor=&limit=`.
 *
 * @throws MailTemplatesError `mail_templates_invalid_query`
 * @example
 * parseHistoryQuery(new URLSearchParams('key=account.welcome'))
 */
export function parseHistoryQuery(params: URLSearchParams): HistoryParams {
  const values = single(params, ['key', 'locale', 'published', 'cursor', 'limit'])
  const key = empty(values.get('key'))
  if (key !== undefined && !isTemplateKey(key))
    bad('key must be a template key such as account.welcome')
  const locale = empty(values.get('locale'))
  if (locale !== undefined && !isLocale(locale)) bad('locale must be a locale such as en or pt-BR')
  const published = empty(values.get('published'))
  if (published !== undefined && published !== 'true' && published !== 'false')
    bad('published must be true or false')
  const cursor = values.get('cursor')
  if (cursor !== undefined && !ROW_ID.test(cursor))
    bad('cursor must be the nextCursor of a previous page')
  return {
    key,
    locale,
    published: published === 'true',
    cursor,
    limit: whole(values.get('limit'), 'limit', 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

/**
 * Parse `GET …/versions?cursor=&limit=` (`cursor` is a version number).
 *
 * @throws MailTemplatesError `mail_templates_invalid_query`
 * @example
 * parseVersionsQuery(new URLSearchParams('limit=10')) // { cursor: undefined, limit: 10 }
 */
export function parseVersionsQuery(params: URLSearchParams): {
  readonly cursor: number | undefined
  readonly limit: number
} {
  const values = single(params, ['cursor', 'limit'])
  const cursor = values.get('cursor')
  if (cursor !== undefined && !VERSION_NUMBER.test(cursor))
    bad('cursor must be the nextCursor of a previous page')
  return {
    cursor: cursor === undefined ? undefined : Number(cursor),
    limit: whole(values.get('limit'), 'limit', 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

/**
 * Refuse any query string (routes that take none).
 *
 * @throws MailTemplatesError `mail_templates_invalid_query`
 * @example
 * parseNoQuery(new URLSearchParams(''))
 */
export function parseNoQuery(params: URLSearchParams): void {
  single(params, [])
}

/** The UI sends an empty filter as `param=`: the same as leaving it out. */
function empty(value: string | undefined): string | undefined {
  return value === '' ? undefined : value
}

function single(params: URLSearchParams, allowed: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (const [name, value] of params) {
    if (!allowed.includes(name))
      bad(
        allowed.length === 0
          ? 'this route takes no query parameters'
          : `unknown parameter (allowed: ${allowed.join(', ')})`,
      )
    if (values.has(name)) bad(`${name} may be given once`)
    values.set(name, value)
  }
  return values
}

function whole(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback
  if (!/^[0-9]{1,7}$/.test(value)) bad(`${name} must be a whole number from ${min} to ${max}`)
  const n = Number(value)
  if (n < min || n > max) bad(`${name} must be a whole number from ${min} to ${max}`)
  return n
}

function bad(message: string): never {
  throw new MailTemplatesError('mail_templates_invalid_query', { message })
}
