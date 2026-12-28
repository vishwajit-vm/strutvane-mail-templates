/**
 * The provider: settings at boot, the service token, boot warnings for missing tables, the screens
 * it registers, and `mailTemplates()` without the provider.
 */
import { Application, defineConfig } from '@strutvane/framework'
import { MANIFEST_PATH, type PermissionProvider } from '@strutvane/framework/contracts'
import { PermissionProviderToken } from '@strutvane/framework/core'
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
    expect(t.logger.messages('warn')).toEqual([])
  })

  it('warns once per missing table at boot', async () => {
    const t = await mailApp({ tables: false })
    expect(
      t.logger
        .messages('warn')
        .filter((message) => message === 'mail-templates: a table is not in the schema'),
    ).toHaveLength(2)
  })

  it('serves the history and editor screens in the manifest to actors with the permissions', async () => {
    const t = await mailApp({
      beforeBoot: (app) =>
        app.container.value(
          PermissionProviderToken,
          grants({
            '1': ['mail-templates.view', 'mail-templates.update'],
            '2': ['mail-templates.view'],
          }),
        ),
    })
    expect(await screenIds(t, actor('1'))).toEqual([
      'mail-templates.history',
      'mail-templates.editor',
    ])
    expect(await screenIds(t, actor('2'))).toEqual(['mail-templates.history'])
    expect(await screenIds(t, actor('3'))).toEqual([])
    const manifest = await t.json('GET', MANIFEST_PATH, { actor: actor('1') })
    const served = JSON.stringify(manifest.body)
    expect(served).toContain('Mail templates')
    expect(served).not.toContain('mail-templates.view')
  })

  it('registers no screens when routes are off', async () => {
    const t = await mailApp({
      settings: { routes: false },
      beforeBoot: (app) =>
        app.container.value(PermissionProviderToken, grants({ '1': ['mail-templates.view'] })),
    })
    expect(await screenIds(t, actor('1'))).toEqual([])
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
