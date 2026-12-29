/**
 * The name rules for every identifier the package accepts: template keys, locales, variable names
 * and version numbers, plus the locale fallback chain.
 *
 * **Why so strict?** Keys and locales reach URLs, SQL (as bound values), policy subjects and JSON
 * a client iterates; variable names become lookups during rendering. Anything outside the
 * patterns is refused, never escaped. Prototype names can never be a variable.
 *
 * @module
 */

/**
 * A template key: dotted lowercase words (`account.welcome`, `billing.invoice-paid`), at most five
 * segments and 150 characters.
 */
export const TEMPLATE_KEY: RegExp = /^[a-z][a-z0-9_-]{0,63}(?:\.[a-z][a-z0-9_-]{0,63}){0,4}$/

/** The longest template key. */
export const MAX_KEY_LENGTH = 150

/**
 * A BCP 47 locale of the shapes the package supports: language (2–3 letters), an optional script
 * (`Hant`) and an optional region (`BR`, `419`). Case is significant (`pt-BR`, not `pt-br`), so one
 * locale has one spelling in URLs and in the database.
 */
export const LOCALE: RegExp = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-[0-9]{3})?$/

/** A variable or list-field name (`name`, `startUrl`, `line_total`). */
export const VARIABLE_NAME: RegExp = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

/** Names that could reach an object's prototype: never declarable, never looked up. */
export const FORBIDDEN_NAMES: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

/** A version number in a URL or a body: a positive integer below ten million. */
export const VERSION_NUMBER: RegExp = /^[1-9][0-9]{0,6}$/

/** A row id in a URL (history entries): a positive integer, a safe JavaScript integer. */
export const ROW_ID: RegExp = /^[1-9][0-9]{0,14}$/

/** Keys a definition may not use, because they name routes of the API. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set(['history'])

/**
 * Is `key` a valid template key?
 *
 * @example
 * isTemplateKey('account.welcome') // true
 */
export function isTemplateKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length <= MAX_KEY_LENGTH &&
    TEMPLATE_KEY.test(key) &&
    !RESERVED_KEYS.has(key)
  )
}

/**
 * Is `locale` a supported BCP 47 tag?
 *
 * @example
 * isLocale('pt-BR') // true
 */
export function isLocale(locale: unknown): locale is string {
  return typeof locale === 'string' && LOCALE.test(locale)
}

/**
 * Is `name` a declarable variable name (the pattern, and never a prototype name)?
 *
 * @example
 * isVariableName('startUrl') // true
 */
export function isVariableName(name: unknown): name is string {
  return typeof name === 'string' && VARIABLE_NAME.test(name) && !FORBIDDEN_NAMES.has(name)
}

/**
 * The locales tried for a mail, in order, without duplicates: the locale itself, then each
 * shorter form (`zh-Hant-TW` → `zh-Hant` → `zh`), then the fallback (RFC-0036 §6).
 *
 * @example
 * localeChain('de-AT', 'en') // ['de-AT', 'de', 'en']
 */
export function localeChain(locale: string, fallback: string): readonly string[] {
  const chain: string[] = []
  const parts = locale.split('-')
  for (let size = parts.length; size >= 1; size--) {
    const candidate = parts.slice(0, size).join('-')
    if (isLocale(candidate) && !chain.includes(candidate)) chain.push(candidate)
  }
  if (!chain.includes(fallback)) chain.push(fallback)
  return chain
}
