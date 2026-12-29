/**
 * The provider: settings at boot, the service token, boot warnings for missing tables, the screens
 * it registers, and `mailTemplates()` without the provider.
 */
import {
  Application,
  type CacheStore,
  defineConfig,
  MemoryCacheStore,
  RateLimitStoreToken,
} from '@strutvane/framework'
import { MANIFEST_PATH, type PermissionProvider } from '@strutvane/framework/contracts'
import { PermissionProviderToken, systemClock } from '@strutvane/framework/core'
import { describe, expect, it } from 'vitest'
import { MailTemplatesError } from '../src/errors.ts'
import { mailTemplates } from '../src/mail-templates.ts'
import MailTemplatesServiceProviderDefault, {
  MailTemplateServiceToken,
  MailTemplatesServiceProvider,
} from '../src/provider.ts'
import { APP_KEY, actor, type MailApp, mailApp, tempDir } from './helpers/app.ts'

function grants(table: Readonly<Record<string, readonly string[]>>): PermissionProvider {
  return {
    async can(who, permission) {
      const allowed = who !== null && (table[who.id] ?? []).includes(permission)
      return allowed
        ? { allowed: true, reason: 'allow:test' }
        : { allowed: false, reason: 'default-deny' }
    },
    async filterFor() {
      throw new Error('not used')
    },
  }
}

async function screenIds(t: MailApp, who: ReturnType<typeof actor>): Promise<string[]> {
  const response = await t.json('GET', MANIFEST_PATH, { actor: who })
  expect(response.status).toBe(200)
  return ((response.body['screens'] as { id: string }[] | undefined) ?? []).map(
    (screen) => screen.id,
  )
}

describe('MailTemplatesServiceProvider', () => {
  it('binds the service with resolved settings', async () => {
    const t = await mailApp({ settings: { maxVersions: 7 } })
    expect(t.app.make(MailTemplateServiceToken).settings.maxVersions).toBe(7)
    expect(MailTemplatesServiceProviderDefault).toBe(MailTemplatesServiceProvider)
    // The test app's rate-limit store is the memory cache: the only boot warning.
    expect(t.logger.messages('warn')).toEqual([
      'mail-templates: test-mail limits are counted per process',
    ])
  })

  it('does not warn about the rate-limit store when it is shared', async () => {
    const shared = new MemoryCacheStore({ clock: systemClock })
    const keys: string[] = []
    const store: CacheStore = {
      get: (key) => shared.get(key),
      has: (key) => shared.has(key),
      put: (key, value, ttl) => shared.put(key, value, ttl),
      add: (key, value, ttl) => shared.add(key, value, ttl),
      increment: (key, by, ttl) => {
        keys.push(key)
        return shared.increment(key, by, ttl)
      },
      ttl: (key) => shared.ttl(key),
      forget: (key) => shared.forget(key),
      flush: () => shared.flush(),
    }
    const t = await mailApp({
      beforeBoot: (app) => app.container.value(RateLimitStoreToken, store),
    })
    expect(t.logger.messages('warn')).toEqual([])
    // Test mails are counted in that store, under keyed hashes only.
    const response = await t.json('POST', '/api/_mail-templates/account.welcome/en/test', {
      actor: actor('1', ['admin']),
      body: { to: 'ada@example.com' },
    })
    expect(response.status).toBe(202)
    const counted = keys.filter((key) => key.startsWith('mail-templates:'))
    expect(counted).toHaveLength(2)
    // Assert the shape, not the absence of "ada": a random 32-hex-digit hash contains "ada" in
    // about one run in 70 (two keys), which made this test flaky in CI.
    for (const key of counted) expect(key).toMatch(/^mail-templates:test:(user|to):[0-9a-f]{32}$/)
  })

  it('warns once per missing table at boot', async () => {
    const t = await mailApp({ tables: false })
    expect(
      t.logger
        .messages('warn')
        .filter((message) => message === 'mail-templates: a table is not in the schema'),
    ).toHaveLength(2)
  })

  it('serves the history screen to actors with the permission whom the policy lets viewAny', async () => {
    const t = await mailApp({
      beforeBoot: (app) =>
        app.container.value(
          PermissionProviderToken,
          grants({
            '1': ['mail_templates.view'],
            '2': ['mail_templates.view'],
            '3': [],
          }),
        ),
    })
    // Permission and viewAny: shown. Permission without viewAny (no role): hidden. viewAny without
    // the permission: hidden. No editor screen in 0.1 (RFC-0036 §8).
    expect(await screenIds(t, actor('1', ['reader']))).toEqual(['mail-templates.history'])
    expect(await screenIds(t, actor('2'))).toEqual([])
    expect(await screenIds(t, actor('3', ['admin']))).toEqual([])
    const manifest = await t.json('GET', MANIFEST_PATH, { actor: actor('1', ['reader']) })
    const served = JSON.stringify(manifest.body)
    expect(served).toContain('Mail templates')
    expect(served).toContain('"/mail-templates"')
    expect(served).not.toContain('mail_templates.view')
    expect(served).not.toContain('template-editor')
  })

  it('places the screen under uiPath and asks for the configured permission', async () => {
    const t = await mailApp({
      settings: { uiPath: '/admin/mail', permissions: { view: 'mail.read' } },
      beforeBoot: (app) =>
        app.container.value(
          PermissionProviderToken,
          grants({ '1': ['mail.read'], '2': ['mail_templates.view'] }),
        ),
    })
    expect(await screenIds(t, actor('1', ['admin']))).toEqual(['mail-templates.history'])
    expect(await screenIds(t, actor('2', ['admin']))).toEqual([])
    const manifest = await t.json('GET', MANIFEST_PATH, { actor: actor('1', ['admin']) })
    expect(JSON.stringify(manifest.body)).toContain('"/admin/mail"')
  })

  it('makes the screen a tenant screen in a tenancy app', async () => {
    const t = await mailApp({
      tenancy: true,
      beforeBoot: (app) =>
        app.container.value(PermissionProviderToken, grants({ '1': ['mail_templates.view'] })),
    })
    // A platform actor (no tenant) gets no tenant screen.
    expect(await screenIds(t, actor('1', ['admin']))).toEqual([])
  })

  it('registers no screens when routes are off', async () => {
    const t = await mailApp({
      settings: { routes: false },
      beforeBoot: (app) =>
        app.container.value(PermissionProviderToken, grants({ '1': ['mail_templates.view'] })),
    })
    expect(await screenIds(t, actor('1', ['admin']))).toEqual([])
  })

  it('stops the boot on an invalid config', async () => {
    await expect(mailApp({ settings: { maxVersions: 0 } })).rejects.toThrow(/maxVersions/)
  })

  it('works with no config file at all', async () => {
    const t = await mailApp({ settings: null })
    expect(t.app.make(MailTemplateServiceToken).settings.path).toBe('/api/_mail-templates')
  })

  it('mailTemplates() says the package is not installed without the provider', async () => {
    const app = Application.configure({ basePath: tempDir(), env: { APP_ENV: 'testing', APP_KEY } })
      .withConfig({
        app: defineConfig(() => ({
          name: 'x',
          env: 'testing',
          debug: false,
          url: 'http://localhost',
          key: APP_KEY,
        })),
      })
      .withProviders([])
      .create()
    await app.boot()
    try {
      await app.run(async () => {
        expect(() => mailTemplates()).toThrow(MailTemplatesError)
        expect(() => mailTemplates()).toThrow(/not installed/)
      })
    } finally {
      await app.shutdown()
    }
  })
})
