/**
 * `config/mail-templates.ts`, validated once at boot (RFC-0036 §9).
 *
 * Unknown keys are refused (a typo such as `locale` for `locales` must not silently allow every
 * locale), and so is every value outside its documented range: a wrong setup is a boot error that
 * names the setting, never a quiet hole.
 *
 * @module
 */
import type { PartLimits } from './compose.ts'
import { MailTemplatesError } from './errors.ts'
import { isLocale } from './names.ts'

/**
 * The config key: `config/mail-templates.ts` is listed in `config/index.ts` as `mailTemplates`
 * (config keys are identifiers there).
 */
export const CONFIG_KEY = 'mailTemplates'

/** The default API path. Its last segment starts with `_` so it never meets a resource route. */
export const DEFAULT_PATH = '/api/_mail-templates'

/**
 * The default admin path of the history screen. RFC-0016 §3.4 stops the boot when a screen path
 * meets a resource's UI path, so an app with a `mail-templates` resource moves it with `uiPath`.
 */
export const DEFAULT_UI_PATH = '/mail-templates'

/** The default permission the history screen needs (the app grants it in its role map). */
export const DEFAULT_VIEW_PERMISSION = 'mail_templates.view'

/**
 * The resolved settings.
 *
 * @example
 * resolveSettings({ locales: ['en', 'de'] }).fallbackLocale // 'en'
 */
export interface MailTemplatesSettings extends PartLimits {
  readonly defaultLocale: string
  readonly fallbackLocale: string
  /**
   * Locales teams may edit; `null` allows the locales each template has a code default in. Why
   * not any well-formed tag: every (key, locale) keeps up to `maxVersions` versions, so an open
   * set would let one editor store without bound by inventing locales.
   */
  readonly locales: readonly string[] | null
  readonly maxVersions: number
  readonly maxListItems: number
  readonly testMailsPerMinute: number
  /** The mailer test mails use; `null` is the default mailer. */
  readonly testMailer: string | null
  readonly path: string
  readonly routes: boolean
  /**
   * Accept `http:` links and images in team markup and `http:` values in `url` variables
   * (default `false`: `https:` only). Code defaults are checked against the same rule at boot;
   * `true` outside `APP_ENV=local` logs a boot warning (RFC-0036 Q6).
   */
  readonly allowHttp: boolean
  /** Where the history screen is placed in the admin (default `/mail-templates`). */
  readonly uiPath: string
  /** The permission the history screen needs (default `mail_templates.view`). */
  readonly viewPermission: `${string}.${string}`
}

const KNOWN_KEYS = [
  'defaultLocale',
  'fallbackLocale',
  'locales',
  'maxVersions',
  'maxTemplateBytes',
  'maxRenderedBytes',
  'maxListItems',
  'testMailsPerMinute',
  'testMailer',
  'path',
  'routes',
  'allowHttp',
  'uiPath',
  'permissions',
] as const

const PERMISSION_KEYS = ['view'] as const

/**
 * Validate `config/mail-templates.ts` (or nothing: every value has a default).
 *
 * @throws MailTemplatesError `mail_templates_invalid_config`, naming the setting
 * @example
 * resolveSettings({ locales: ['en', 'de'], maxVersions: 20 })
 */
export function resolveSettings(input: unknown): MailTemplatesSettings {
  const raw = input ?? {}
  if (!isPlainObject(raw)) throw setting('(root)', 'an object')
  for (const key of Object.keys(raw))
    if (!(KNOWN_KEYS as readonly string[]).includes(key))
      throw setting(key.slice(0, 64), `one of the known settings (${KNOWN_KEYS.join(', ')})`)
  const fallbackLocale = locale(raw['fallbackLocale'], 'fallbackLocale')
  const defaultLocale = locale(raw['defaultLocale'], 'defaultLocale')
  const locales = localeList(raw['locales'])
  if (locales !== null) {
    if (!locales.includes(fallbackLocale))
      throw setting('locales', 'a list that includes fallbackLocale')
    if (!locales.includes(defaultLocale))
      throw setting('locales', 'a list that includes defaultLocale')
  }
  return Object.freeze({
    defaultLocale,
    fallbackLocale,
    locales,
    maxVersions: whole(raw['maxVersions'], 'maxVersions', 1, 500, 50),
    maxTemplateBytes: whole(raw['maxTemplateBytes'], 'maxTemplateBytes', 1_000, 1_000_000, 100_000),
    maxRenderedBytes: whole(
      raw['maxRenderedBytes'],
      'maxRenderedBytes',
      10_000,
      10_000_000,
      1_000_000,
    ),
    maxListItems: whole(raw['maxListItems'], 'maxListItems', 1, 10_000, 200),
    testMailsPerMinute: whole(raw['testMailsPerMinute'], 'testMailsPerMinute', 1, 60, 5),
    testMailer: mailer(raw['testMailer']),
    path: path(raw['path']),
    routes: bool(raw['routes'], 'routes', true),
    allowHttp: bool(raw['allowHttp'], 'allowHttp', false),
    uiPath: uiPath(raw['uiPath']),
    viewPermission: viewPermission(raw['permissions']),
  })
}

/**
 * May teams edit this locale of a template under these settings? With `locales: null`, only the
 * locales the template has a code default in; otherwise the listed ones.
 *
 * @example
 * editableLocale(settings, ['en', 'de'], 'de') // true when locales is null or includes 'de'
 */
export function editableLocale(
  settings: MailTemplatesSettings,
  defaults: Iterable<string>,
  value: string,
): boolean {
  if (!isLocale(value)) return false
  if (settings.locales !== null) return settings.locales.includes(value)
  for (const locale of defaults) if (locale === value) return true
  return false
}

function locale(raw: unknown, name: string): string {
  if (raw === undefined) return 'en'
  if (!isLocale(raw)) throw setting(name, 'a locale such as en or pt-BR')
  return raw
}

function localeList(raw: unknown): readonly string[] | null {
  if (raw === undefined || raw === null) return null
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 100 ||
    !raw.every((item) => isLocale(item))
  )
    throw setting('locales', 'null, or a list of 1 to 100 locales such as en or pt-BR')
  return Object.freeze([...new Set(raw as string[])])
}

function whole(raw: unknown, name: string, min: number, max: number, fallback: number): number {
  if (raw === undefined) return fallback
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max)
    throw setting(name, `a whole number from ${min} to ${max}`)
  return raw
}

function mailer(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(raw))
    throw setting('testMailer', 'null, or the name of a mailer in config/mail.ts')
  return raw
}

function path(raw: unknown): string {
  if (raw === undefined) return DEFAULT_PATH
  if (typeof raw !== 'string' || !/^(?:\/[A-Za-z0-9_-]{1,50}){1,5}$/.test(raw))
    throw setting('path', `a path such as ${DEFAULT_PATH} (segments of letters, digits, _ and -)`)
  if (!(raw.split('/').at(-1) ?? '').startsWith('_'))
    throw setting(
      'path',
      `a path whose last segment starts with _ (such as ${DEFAULT_PATH}), so it never shadows a resource route`,
    )
  return raw
}

function uiPath(raw: unknown): string {
  if (raw === undefined) return DEFAULT_UI_PATH
  if (typeof raw !== 'string' || !/^(?:\/[a-z0-9][a-z0-9_-]{0,49}){1,3}$/.test(raw))
    throw setting('uiPath', `a path such as ${DEFAULT_UI_PATH} (one to three lowercase segments)`)
  return raw
}

function viewPermission(raw: unknown): `${string}.${string}` {
  if (raw === undefined) return DEFAULT_VIEW_PERMISSION
  if (!isPlainObject(raw)) throw setting('permissions', 'an object such as { view: ... }')
  for (const key of Object.keys(raw))
    if (!(PERMISSION_KEYS as readonly string[]).includes(key))
      throw setting(`permissions.${key.slice(0, 64)}`, 'a known permission (view)')
  const view = raw['view']
  if (view === undefined) return DEFAULT_VIEW_PERMISSION
  if (
    typeof view !== 'string' ||
    !/^[a-z][a-z0-9_]{0,63}(?:\.[a-z][a-z0-9_]{0,63}){1,3}$/.test(view)
  )
    throw setting('permissions.view', `a permission name such as ${DEFAULT_VIEW_PERMISSION}`)
  return view as `${string}.${string}`
}

function bool(raw: unknown, name: string, fallback: boolean): boolean {
  if (raw === undefined) return fallback
  if (typeof raw !== 'boolean') throw setting(name, 'true or false')
  return raw
}

function setting(name: string, expected: string): MailTemplatesError {
  return new MailTemplatesError('mail_templates_invalid_config', {
    message: `config/mail-templates.ts: ${name} must be ${expected}.`,
  })
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
