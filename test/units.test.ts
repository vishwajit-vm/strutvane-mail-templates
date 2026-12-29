/**
 * Small units: settings, names, request bodies, query strings, errors, the test-mail limiter,
 * screens and the code rules every source file obeys (no eval, no `new Function`, no `console`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { MemoryCacheStore, type PolicyRegistry } from '@strutvane/framework'
import { createTestClock } from '@strutvane/framework/core'
import { describe, expect, it } from 'vitest'
import {
  invalid,
  issue,
  isTenantRequired,
  isUniqueViolation,
  MailTemplatesError,
  PROBLEMS,
} from '../src/errors.ts'
import { parseHistoryQuery, parseNoQuery, parseVersionsQuery } from '../src/http/query.ts'
import { problem, problemFrom } from '../src/http/respond.ts'
import { checkEmpty, checkPreview, checkPublish, checkSave, checkTest } from '../src/input.ts'
import { MAIL_TEMPLATES_MESSAGES } from '../src/messages.ts'
import { isLocale, isTemplateKey, isVariableName, localeChain } from '../src/names.ts'
import { keyedHash, TestMailLimiter } from '../src/rate-limit.ts'
import { historyScreen, screenRegistrations } from '../src/screens.ts'
import { editableLocale, resolveSettings } from '../src/settings.ts'

function codesOf(work: () => unknown): string[] {
  try {
    work()
  } catch (error) {
    if (error instanceof MailTemplatesError)
      return error.issues.map((item) => `${item.field}:${item.code}`)
    throw error
  }
  return []
}

describe('resolveSettings', () => {
  it('has safe defaults', () => {
    expect(resolveSettings(undefined)).toEqual({
      defaultLocale: 'en',
      fallbackLocale: 'en',
      locales: null,
      maxVersions: 50,
      maxTemplateBytes: 100_000,
      maxRenderedBytes: 1_000_000,
      maxListItems: 200,
      testMailsPerMinute: 5,
      testMailer: null,
      path: '/api/_mail-templates',
      routes: true,
      allowHttp: false,
      uiPath: '/mail-templates',
      viewPermission: 'mail_templates.view',
    })
  })

  it('accepts every documented value', () => {
    const settings = resolveSettings({
      defaultLocale: 'de',
      fallbackLocale: 'en',
      locales: ['en', 'de', 'de', 'pt-BR'],
      maxVersions: 1,
      testMailer: 'smtp',
      path: '/admin/_mt',
      routes: false,
    })
    expect(settings.locales).toEqual(['en', 'de', 'pt-BR'])
    expect(editableLocale(settings, ['en'], 'de')).toBe(true)
    expect(editableLocale(settings, ['fr'], 'fr')).toBe(false)
    // locales: null allows the locales a template has a code default in, nothing else (bounded
    // storage: an editor can't invent locales to keep versions without limit).
    expect(editableLocale(resolveSettings({}), ['en', 'fr'], 'fr')).toBe(true)
    expect(editableLocale(resolveSettings({}), ['en'], 'fr')).toBe(false)
    expect(editableLocale(resolveSettings({}), ['en'], 'zzz')).toBe(false)
    expect(editableLocale(resolveSettings({}), ['not a locale'], 'not a locale')).toBe(false)
  })

  it.each([
    [[], /\(root\) must be an object/],
    [{ locale: ['en'] }, /locale must be one of the known settings/],
    [{ fallbackLocale: 'english' }, /fallbackLocale must be a locale/],
    [{ defaultLocale: 5 }, /defaultLocale must be a locale/],
    [{ locales: [] }, /locales must be null, or a list/],
    [{ locales: ['de'] }, /includes fallbackLocale/],
    [{ locales: ['en'], defaultLocale: 'de' }, /includes defaultLocale/],
    [{ maxVersions: 0 }, /maxVersions must be a whole number from 1 to 500/],
    [{ maxTemplateBytes: 1.5 }, /maxTemplateBytes/],
    [{ maxRenderedBytes: 99 }, /maxRenderedBytes/],
    [{ maxListItems: 10_001 }, /maxListItems/],
    [{ testMailsPerMinute: '5' }, /testMailsPerMinute/],
    [{ testMailer: 'Bad Name' }, /testMailer/],
    [{ path: 'api/x' }, /path must be a path/],
    [{ path: '/api/mail-templates' }, /last segment starts with _/],
    [{ routes: 'yes' }, /routes must be true or false/],
  ])('refuses %j', (input, message) => {
    expect(() => resolveSettings(input)).toThrow(message)
  })
})

describe('names', () => {
  it('checks keys, locales and variable names', () => {
    expect(isTemplateKey('account.welcome')).toBe(true)
    expect(isTemplateKey('orders.shipped_v2')).toBe(true)
    expect(isTemplateKey('history')).toBe(false)
    expect(isTemplateKey('Account')).toBe(false)
    expect(isTemplateKey('a..b')).toBe(false)
    expect(isTemplateKey(5)).toBe(false)
    expect(isLocale('pt-BR')).toBe(true)
    expect(isLocale('zh-Hant-TW')).toBe(true)
    expect(isLocale('es-419')).toBe(true)
    expect(isLocale('EN')).toBe(false)
    expect(isLocale('en_US')).toBe(false)
    expect(isVariableName('startUrl')).toBe(true)
    expect(isVariableName('constructor')).toBe(false)
    expect(isVariableName('__proto__')).toBe(false)
    expect(isVariableName('_x')).toBe(false)
  })

  it('builds the locale chain', () => {
    expect(localeChain('de-AT', 'en')).toEqual(['de-AT', 'de', 'en'])
    expect(localeChain('zh-Hant-TW', 'en')).toEqual(['zh-Hant-TW', 'zh-Hant', 'zh', 'en'])
    expect(localeChain('en', 'en')).toEqual(['en'])
  })
})

describe('request bodies', () => {
  it('checks a save', () => {
    expect(checkSave({ subject: 'Hi', html: '<p>x</p>', baseVersion: 0, publish: true })).toEqual({
      parts: { subject: 'Hi', html: '<p>x</p>', text: undefined },
      baseVersion: 0,
      publish: true,
    })
    expect(
      codesOf(() =>
        checkSave({
          subject: 'x',
          tenant_id: 'b',
          author_id: 'x',
          version: 9,
          publish: 'yes',
          baseVersion: -1,
        }),
      ),
    ).toEqual([
      'tenant_id:unknown_key',
      'author_id:unknown_key',
      'version:unknown_key',
      'baseVersion:out_of_range',
      'publish:invalid_type',
    ])
    expect(codesOf(() => checkSave(JSON.parse('{"__proto__": {"x": 1}}')))).toEqual([
      ':unknown_key', // a prototype name is never echoed
    ])
    expect(codesOf(() => checkSave(null))).toEqual([':invalid_type'])
    expect(codesOf(() => checkSave([]))).toEqual([':invalid_type'])
  })

  it('checks publish, unpublish, preview and test bodies', () => {
    expect(checkPublish({ version: 3 })).toBe(3)
    expect(codesOf(() => checkPublish({}))).toEqual(['version:required'])
    expect(codesOf(() => checkPublish({ version: 0 }))).toEqual(['version:out_of_range'])
    expect(codesOf(() => checkPublish({ version: 1.5 }))).toEqual(['version:out_of_range'])
    expect(codesOf(() => checkPublish({ version: 10_000_000 }))).toEqual(['version:out_of_range'])
    expect(() => checkEmpty(undefined)).not.toThrow()
    expect(() => checkEmpty({})).not.toThrow()
    expect(codesOf(() => checkEmpty({ x: 1 }))).toEqual(['x:unknown_key'])
    expect(checkPreview(undefined)).toEqual({ kind: 'current' })
    expect(checkPreview({ version: 2 })).toEqual({ kind: 'version', version: 2 })
    expect(checkPreview({ subject: 'x', html: 'y' })).toMatchObject({ kind: 'parts' })
    expect(codesOf(() => checkPreview({ version: 2, html: 'y' }))).toEqual([':mixed_body'])
    expect(checkTest({ to: 'ada@example.com' })).toEqual({
      to: 'ada@example.com',
      version: undefined,
    })
    expect(checkTest({ to: 'ada@example.com', version: 4 })).toEqual({
      to: 'ada@example.com',
      version: 4,
    })
    for (const to of [
      'Ada <ada@example.com>',
      'a@example.com, b@example.com',
      'a@example.com\r\nBcc: x@y.z',
      5,
      `${'a'.repeat(250)}@example.com`,
    ])
      expect(codesOf(() => checkTest({ to }))).toEqual(['to:invalid_email'])
    expect(codesOf(() => checkTest({}))).toEqual(['to:required'])
  })
})

describe('query strings', () => {
  it('parses the history query strictly', () => {
    expect(
      parseHistoryQuery(
        new URLSearchParams('key=account.welcome&locale=de&published=true&cursor=12&limit=10'),
      ),
    ).toEqual({
      key: 'account.welcome',
      locale: 'de',
      published: true,
      cursor: '12',
      limit: 10,
    })
    expect(parseHistoryQuery(new URLSearchParams('key=&locale=&published='))).toMatchObject({
      key: undefined,
      locale: undefined,
      published: false,
    })
    for (const query of [
      'nope=1',
      'key=a&key=b',
      'key=Bad',
      'locale=english',
      'published=yes',
      'cursor=0',
      'cursor=x',
      'limit=0',
      'limit=101',
      'limit=1e2',
    ])
      expect(() => parseHistoryQuery(new URLSearchParams(query))).toThrow(MailTemplatesError)
  })

  it('parses the versions query and refuses query strings elsewhere', () => {
    expect(parseVersionsQuery(new URLSearchParams('cursor=4'))).toEqual({ cursor: 4, limit: 25 })
    expect(() => parseVersionsQuery(new URLSearchParams('cursor=0'))).toThrow(/cursor/)
    expect(() => parseNoQuery(new URLSearchParams('x=1'))).toThrow(/takes no query parameters/)
  })
})

describe('errors and responses', () => {
  it('has a catalog entry and a hint for every code', () => {
    for (const [code, entry] of Object.entries(PROBLEMS)) {
      expect(code).toMatch(/^mail_templates_[a-z_]+$/)
      expect(entry.hint.length).toBeGreaterThan(10)
    }
  })

  it('fills messages from the catalog only', () => {
    expect(issue(['subject'], 'too_long', { max: 255 }, 'subject')).toEqual({
      path: ['subject'],
      field: 'subject',
      code: 'too_long',
      params: { max: 255 },
      message: 'The subject may have at most 255 characters.',
    })
    expect(issue([], 'unheard_of').message).toBe('The value is invalid.')
    expect(invalid(Array.from({ length: 30 }, () => issue([], 'required'))).issues).toHaveLength(20)
  })

  it('answers problems with safe headers and field errors', async () => {
    const response = problemFrom(
      invalid([
        issue(['subject'], 'required', {}, 'subject'),
        issue(['subject'], 'empty', {}, 'subject'),
      ]),
    )
    expect(response.status).toBe(422)
    expect(response.headers.get('content-type')).toBe('application/problem+json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as { fieldErrors: Record<string, string[]> }
    expect(body.fieldErrors['subject']).toHaveLength(2)
    expect((await problem('mail_templates_not_found').json()) as unknown).toMatchObject({
      status: 404,
      code: 'mail_templates_not_found',
    })
  })

  it('recognises tenant and unique errors by name and code', () => {
    const named = (name: string, code?: string) =>
      Object.assign(new Error('x'), { name, ...(code === undefined ? {} : { code }) })
    expect(isTenantRequired(named('TenantRequiredError'))).toBe(true)
    expect(isTenantRequired(named('Error', 'tenant_required'))).toBe(true)
    expect(isTenantRequired('tenant_required')).toBe(false)
    for (const code of ['unique_violation', '23505', 'SQLITE_CONSTRAINT_UNIQUE', 'ER_DUP_ENTRY'])
      expect(isUniqueViolation(named('Error', code))).toBe(true)
    expect(isUniqueViolation(named('UniqueViolationError'))).toBe(true)
    expect(isUniqueViolation(named('Error', '23503'))).toBe(false)
    expect(isUniqueViolation({ code: '23505' })).toBe(false)
  })
})

describe('TestMailLimiter', () => {
  const secret = new Uint8Array(32).fill(7)
  const setup = (perMinute: number) => {
    const clock = createTestClock(0)
    const store = new MemoryCacheStore({ clock })
    return { clock, store, limiter: new TestMailLimiter(perMinute, () => store, secret) }
  }

  it('allows perMinute mails per user and per recipient in a 60-second window', async () => {
    const { clock, limiter } = setup(2)
    const take = (user: string, to: string) => limiter.take('t1', user, to)
    expect([
      await take('1', 'a@x.test'),
      await take('1', 'b@x.test'),
      await take('1', 'c@x.test'),
      await take('2', 'd@x.test'),
    ]).toEqual([true, true, false, true])
    clock.advance(60_000)
    expect(await take('1', 'e@x.test')).toBe(true)
  })

  it('counts a mailbox across users and teams, and a refused mail against nobody', async () => {
    const { limiter } = setup(1)
    expect(await limiter.take('t1', '1', 'Ada+a@X.test')).toBe(true)
    // Another user in another team, same mailbox: refused.
    expect(await limiter.take('t2', '2', 'ada@x.test')).toBe(false)
    // The refused mail gave its user unit back: user 2 may still mail someone else.
    expect(await limiter.take('t2', '2', 'bob@x.test')).toBe(true)
  })

  it('keeps users of different teams apart', async () => {
    const { limiter } = setup(1)
    expect(await limiter.take('t1', '1', 'a@x.test')).toBe(true)
    expect(await limiter.take('t2', '1', 'b@x.test')).toBe(true)
    expect(await limiter.take(undefined, '1', 'c@x.test')).toBe(true)
  })

  it('keys counters by an HMAC: no address or id in the store, same key in every process', async () => {
    const { store, limiter } = setup(5)
    const keys = limiter.keys('t1', '7', 'ada@example.com')
    expect(keys).toHaveLength(2)
    for (const key of keys) {
      expect(key).toMatch(/^mail-templates:test:(?:user|to):[0-9a-f]{32}$/)
      expect(key).not.toContain('ada')
      expect(key).not.toContain('example')
    }
    const other = new TestMailLimiter(5, () => store, secret)
    expect(other.keys('t1', '7', 'ADA@example.com')).toEqual(keys)
    const rotated = new TestMailLimiter(5, () => store, new Uint8Array(32).fill(8))
    expect(rotated.keys('t1', '7', 'ada@example.com')).not.toEqual(keys)
    expect(keyedHash(secret, 'x')).toHaveLength(32)
  })

  it('never gives back the unit that went over, and no counter drops below zero', async () => {
    const { clock, store } = setup(1)
    const limiter = new TestMailLimiter(1, () => store, secret)
    const [userKey, toKey] = limiter.keys('t1', '1', 'a@x.test')
    expect(await limiter.take('t1', '1', 'a@x.test')).toBe(true)
    expect(await limiter.take('t1', '1', 'a@x.test')).toBe(false)
    // The user key went over and stays over; the recipient key was never reached.
    expect(await store.get(userKey ?? '')).toBe(2)
    expect(await store.get(toKey ?? '')).toBe(1)
    // A window that ends between counting and giving back: the give-back is clamped at zero.
    clock.advance(60_000)
    const slow = Object.create(store) as typeof store
    slow.increment = async (key, by, ttl) => {
      if (key === toKey && by === 1) {
        clock.advance(60_000)
        return 5
      }
      return store.increment(key, by, ttl)
    }
    const racing = new TestMailLimiter(1, () => slow, secret)
    expect(await racing.take('t1', '1', 'a@x.test')).toBe(false)
    expect(await store.get(userKey ?? '')).toBe(0)
    expect(await limiter.take('t1', '1', 'a@x.test')).toBe(true)
    expect(await limiter.take('t1', '1', 'a@x.test')).toBe(false)
  })

  it('gives back what it counted when the store fails, and passes the error on', async () => {
    const { store } = setup(5)
    let calls = 0
    const flaky = Object.create(store) as typeof store
    flaky.increment = async (key, by, ttl) => {
      calls++
      if (calls === 2) throw new Error('store down')
      return store.increment(key, by, ttl)
    }
    const limiter = new TestMailLimiter(5, () => flaky, secret)
    await expect(limiter.take('t1', '1', 'a@x.test')).rejects.toThrow('store down')
    const [userKey] = limiter.keys('t1', '1', 'a@x.test')
    expect(await store.get(userKey ?? '')).toBe(0)
  })
})

describe('screens', () => {
  const settings = resolveSettings({ path: '/x/_y' })
  const deny = (): PolicyRegistry => ({ allows: async () => false }) as unknown as PolicyRegistry

  it('builds the history screen from the paths and labels every text with our catalog', () => {
    const screen = historyScreen({ path: '/api/_mail-templates', uiPath: '/mail-templates' })
    expect(screen.path).toBe('/mail-templates')
    expect(screen.list.endpoint).toBe('/api/_mail-templates/history')
    expect(screen.detail?.endpoint).toBe('/api/_mail-templates/history/{id}')
    expect(
      screen.detail?.fields.every((field) => field.key === 'subject' || field.format === 'code'),
    ).toBe(true)
    const keys =
      JSON.stringify(screenRegistrations(settings, deny, false).map((r) => r.screen)).match(
        /"key":"mail-templates\.[^"]+"/g,
      ) ?? []
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys)
      expect(Object.hasOwn(MAIL_TEMPLATES_MESSAGES, key.slice(7, -1))).toBe(true)
  })

  it('registers only the history screen: permission, viewAny check, audience by tenancy', async () => {
    const registrations = screenRegistrations(settings, deny, false)
    expect(registrations.map((r) => r.screen.id)).toEqual(['mail-templates.history'])
    const [history] = registrations
    expect(history?.permission).toBe('mail_templates.view')
    expect(history?.audience).toBe('any')
    expect(screenRegistrations(settings, deny, true)[0]?.audience).toBe('tenant')
    const context = {
      actor: null,
      tenant: undefined,
      request: new Request('http://localhost/'),
      clientAddress: undefined,
      signal: new AbortController().signal,
    }
    expect(await history?.visible?.(context)).toBe(false)
    const asked: string[] = []
    const allow = (): PolicyRegistry =>
      ({
        allows: async (_target: unknown, ability: string) => {
          asked.push(ability)
          return true
        },
      }) as unknown as PolicyRegistry
    expect(await screenRegistrations(settings, allow, false)[0]?.visible?.(context)).toBe(true)
    expect(asked).toEqual(['viewAny'])
    const throwing = (): PolicyRegistry =>
      ({
        allows: async () => {
          throw new Error('policy failed')
        },
      }) as unknown as PolicyRegistry
    expect(await screenRegistrations(settings, throwing, false)[0]?.visible?.(context)).toBe(false)
    // A registry that can't be resolved (not bound yet) hides the screen too.
    const unbound = (): PolicyRegistry => {
      throw new Error('PolicyRegistryToken is not bound')
    }
    expect(await screenRegistrations(settings, unbound, false)[0]?.visible?.(context)).toBe(false)
  })

  it('validates uiPath and permissions.view', () => {
    expect(resolveSettings({ uiPath: '/admin/mail' }).uiPath).toBe('/admin/mail')
    expect(resolveSettings({ permissions: { view: 'mail.read' } }).viewPermission).toBe('mail.read')
    expect(resolveSettings({ permissions: {} }).viewPermission).toBe('mail_templates.view')
    for (const uiPath of ['mail', '/Mail', '/a/b/c/d', '/../x', 7])
      expect(() => resolveSettings({ uiPath })).toThrow(/uiPath/)
    for (const permissions of [null, [], { view: 'nodot' }, { view: 'A.b' }, { edit: 'a.b' }])
      expect(() => resolveSettings({ permissions })).toThrow(/permissions/)
  })
})

describe('code rules', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : [path]
    })

  it('never compiles text to code, never prints, never uses any', () => {
    for (const file of files(join(import.meta.dirname, '..', 'src'))) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(
        /\beval\s*\(|new\s+Function\s*\(|\bFunction\s*\(|setTimeout\s*\(\s*['"`]/,
      )
      expect(source, file).not.toMatch(/\bconsole\./)
      expect(source, file).not.toMatch(/:\s*any\b|as\s+any\b/)
      expect(source, file).not.toMatch(/\bdangerouslySetInnerHTML\b|\binnerHTML\b/)
    }
  })

  it('never hands template text to the framework message formatter (only its own fixed catalog)', () => {
    for (const file of files(join(import.meta.dirname, '..', 'src'))) {
      const source = readFileSync(file, 'utf8')
      // Templates go through the package's own linear parser; the framework's message catalog
      // is used only for this package's own catalog keys, in one file.
      if (file.endsWith('messages.ts')) continue
      expect(source, file).not.toMatch(/\bformatMessage\b|\bMessageFormatter\b|\bformat\s*\(/)
      expect(source, file).not.toMatch(/\bdefineMessages\b/)
    }
    // In messages.ts the formatter only ever sees a catalog template (ours or the app's), and the
    // rendered subject of a test mail is joined after formatting, never formatted.
    const messages = readFileSync(join(import.meta.dirname, '..', 'src', 'messages.ts'), 'utf8')
    expect(messages.match(/\bformatMessage\(/g)).toHaveLength(1)
    expect(messages).toContain('formatMessage(template, params')
    // The prefix is joined to the subject outside the formatter.
    expect(messages).toContain(['`$', '{prefix} $', '{subject}`'].join(''))
  })
})
