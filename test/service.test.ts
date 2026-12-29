/**
 * The service against real engines (SQLite and PGlite): saving versions, conflicts, publish,
 * rollback, unpublish, pruning, history paging and filters, resolution with every fallback, and
 * tenant isolation.
 */
import { sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { MailTemplatesError } from '../src/errors.ts'
import type { MailTemplateService } from '../src/service.ts'
import {
  type EngineName,
  mailApp,
  receipt,
  TENANT_A,
  TENANT_B,
  WELCOME_DATA,
  welcome,
} from './helpers/app.ts'

const PARTS = {
  subject: 'Hello {{ name }}',
  html: '<p>Hello {{ name }}</p>',
  text: 'Hello {{ name }}',
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    if (error instanceof MailTemplatesError) return error.code
    throw error
  }
  return 'ok'
}

const save = (
  service: MailTemplateService,
  parts: Record<string, unknown> = PARTS,
  extra: { baseVersion?: number; publish?: boolean } = {},
) =>
  service.save(
    'account.welcome',
    'en',
    { parts, baseVersion: extra.baseVersion, publish: extra.publish ?? false },
    'u1',
  )

describe.each<EngineName>(['sqlite', 'pglite'])('service on %s', (engine) => {
  it('saves versions, publishes, rolls back and unpublishes', async () => {
    const t = await mailApp({ engine, settings: { locales: ['en', 'de', 'fr'] } })
    await t.as(undefined, async (service) => {
      const first = await save(service, PARTS, { baseVersion: 0 })
      expect(first).toMatchObject({
        version: 1,
        subject: 'Hello {{ name }}',
        published: false,
        authorId: 'u1',
        text: 'Hello {{ name }}',
      })
      expect(first.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      const second = await save(
        service,
        { ...PARTS, subject: 'Hey {{ name }}' },
        { baseVersion: 1, publish: true },
      )
      expect(second).toMatchObject({ version: 2, published: true })
      expect((await service.resolve(welcome, 'en')).version).toBe(2)
      expect(await service.publish('account.welcome', 'en', 1)).toEqual({
        locale: 'en',
        hasDefault: true,
        publishedVersion: 1,
        latestVersion: 2,
      })
      const resolved = await service.resolve(welcome, 'en')
      expect(resolved).toMatchObject({ source: 'custom', version: 1, locale: 'en' })
      expect(service.render(welcome, resolved, WELCOME_DATA).subject).toBe('Hello Grace')
      expect(await service.unpublish('account.welcome', 'en')).toMatchObject({
        publishedVersion: null,
        latestVersion: 2,
      })
      expect((await service.resolve(welcome, 'en')).source).toBe('default')
      expect(await service.unpublish('account.welcome', 'fr')).toMatchObject({
        publishedVersion: null,
        latestVersion: 0,
        hasDefault: false,
      })
    })
  })

  it('refuses a stale base version, unknown templates, locales and versions, and invalid parts', async () => {
    const t = await mailApp({ engine, settings: { locales: ['en', 'de'] } })
    await t.as(undefined, async (service) => {
      await save(service)
      expect(await codeOf(save(service, PARTS, { baseVersion: 0 }))).toBe('mail_templates_conflict')
      expect(
        await codeOf(
          service.save(
            'nope.key',
            'en',
            { parts: PARTS, baseVersion: undefined, publish: false },
            null,
          ),
        ),
      ).toBe('mail_templates_not_found')
      expect(
        await codeOf(
          service.save(
            'account.welcome',
            'fr',
            { parts: PARTS, baseVersion: undefined, publish: false },
            null,
          ),
        ),
      ).toBe('mail_templates_not_found')
      expect(await codeOf(service.version('account.welcome', 'en', 9))).toBe(
        'mail_templates_not_found',
      )
      expect(await codeOf(service.version('account.welcome', 'de', 1))).toBe(
        'mail_templates_not_found',
      )
      expect(await codeOf(service.publish('account.welcome', 'en', 9))).toBe(
        'mail_templates_not_found',
      )
      expect(await codeOf(save(service, { subject: 'x', html: '<script>x</script>' }))).toBe(
        'mail_templates_validation_failed',
      )
      const [row] = await t.raw(sql`SELECT count(*) AS n FROM mail_template_versions`)
      expect(Number(row?.['n'])).toBe(1)
    })
  })

  it('serialises concurrent saves from the same base: one wins, the other is a conflict', async () => {
    const t = await mailApp({ engine })
    await t.as(undefined, async (service) => {
      await save(service)
      const results = await Promise.allSettled([
        save(service, PARTS, { baseVersion: 1 }),
        save(service, PARTS, { baseVersion: 1 }),
      ])
      const outcomes = results
        .map((result) =>
          result.status === 'fulfilled' ? 'ok' : (result.reason as MailTemplatesError).code,
        )
        .sort()
      expect(outcomes).toEqual(['mail_templates_conflict', 'ok'])
      const page = await service.versions('account.welcome', 'en')
      expect(page.data.map((version) => version.version)).toEqual([2, 1])
    })
  })

  it('prunes the oldest versions past maxVersions, never the published one', async () => {
    const t = await mailApp({ engine, settings: { maxVersions: 3 } })
    await t.as(undefined, async (service) => {
      await save(service, PARTS, { publish: true })
      for (let index = 0; index < 4; index++) await save(service)
      const versions = (await service.versions('account.welcome', 'en')).data.map(
        (version) => version.version,
      )
      expect(versions).toEqual([5, 4, 1])
      expect((await service.resolve(welcome, 'en')).version).toBe(1)
    })
  })

  it('pages versions newest first', async () => {
    const t = await mailApp({ engine })
    await t.as(undefined, async (service) => {
      expect(await service.versions('account.welcome', 'en')).toEqual({
        data: [],
        hasMore: false,
        nextCursor: undefined,
        size: 25,
      })
      for (let index = 0; index < 5; index++) await save(service)
      const first = await service.versions('account.welcome', 'en', { limit: 2 })
      expect(first.data.map((version) => version.version)).toEqual([5, 4])
      expect(first).toMatchObject({ hasMore: true, nextCursor: '4' })
      const next = await service.versions('account.welcome', 'en', { limit: 2, cursor: 4 })
      expect(next.data.map((version) => version.version)).toEqual([3, 2])
      const last = await service.versions('account.welcome', 'en', { limit: 2, cursor: 2 })
      expect(last).toMatchObject({ hasMore: false, nextCursor: undefined })
      expect(last.data.map((version) => version.version)).toEqual([1])
    })
  })

  it('lists and shows templates with their states', async () => {
    const t = await mailApp({ engine, settings: { locales: ['en', 'de', 'fr'] } })
    await t.as(undefined, async (service) => {
      await save(service, PARTS, { publish: true })
      await service.save(
        'account.welcome',
        'fr',
        { parts: PARTS, baseVersion: undefined, publish: false },
        null,
      )
      const list = await service.list()
      expect(list.map((summary) => summary.key)).toEqual(['account.welcome', 'billing.receipt'])
      expect(list[0]?.locales).toEqual([
        { locale: 'de', hasDefault: true, publishedVersion: null, latestVersion: 0 },
        { locale: 'en', hasDefault: true, publishedVersion: 1, latestVersion: 1 },
        { locale: 'fr', hasDefault: false, publishedVersion: null, latestVersion: 1 },
      ])
      const detail = await service.show('account.welcome')
      expect(detail.description).toBe('Sent right after sign-up')
      expect(detail.variables.map((variable) => [variable.name, variable.kind])).toEqual([
        ['name', 'text'],
        ['startUrl', 'url'],
        ['trial', 'boolean'],
        ['items', 'list'],
      ])
      expect(detail.variables[3]?.fields?.[0]).toMatchObject({
        name: 'title',
        kind: 'text',
        sample: 'Guide',
      })
      expect(detail.defaults['de']).toEqual({
        subject: 'Willkommen, {{ name }}',
        html: '<p>Hallo {{ name }}</p>',
        text: null,
      })
      expect(await codeOf(service.show('nope.key'))).toBe('mail_templates_not_found')
    })
  })

  it('pages the history across templates with filters and a visibility guard', async () => {
    const t = await mailApp({ engine })
    await t.as(undefined, async (service) => {
      await save(service, PARTS, { publish: true }) // id 1, welcome/en v1 (published)
      await save(service) // welcome/en v2
      await service.save(
        'billing.receipt',
        'en',
        { parts: { subject: 'R', html: '<p>R</p>' }, baseVersion: undefined, publish: true },
        null,
      )
      await service.save(
        'account.welcome',
        'de',
        { parts: PARTS, baseVersion: undefined, publish: false },
        null,
      )
      const all = await service.history({ limit: 2 })
      expect(all.data.map((entry) => `${entry.key}/${entry.locale}/${entry.version}`)).toEqual([
        'account.welcome/de/1',
        'billing.receipt/en/1',
      ])
      expect(all.hasMore).toBe(true)
      const rest = await service.history({
        limit: 2,
        ...(all.nextCursor === undefined ? {} : { cursor: all.nextCursor }),
      })
      expect(rest.data.map((entry) => entry.version)).toEqual([2, 1])
      expect(rest.hasMore).toBe(false)
      const published = await service.history({ published: true })
      expect(published.data.map((entry) => `${entry.key}/${entry.version}`)).toEqual([
        'billing.receipt/1',
        'account.welcome/1',
      ])
      expect(
        (await service.history({ key: 'account.welcome', locale: 'en' })).data.map(
          (entry) => entry.version,
        ),
      ).toEqual([2, 1])
      expect((await service.history({ key: 'nope.key' })).data).toEqual([])
      const hidden = await service.history({
        visible: async (key) => !key.startsWith('billing.'),
        limit: 2,
      })
      expect(hidden.data.map((entry) => entry.key)).toEqual(['account.welcome', 'account.welcome'])
      const first = all.data[0]
      if (first === undefined) throw new Error('setup')
      expect(await service.historyEntry(String(first.id))).toMatchObject({
        key: 'account.welcome',
        locale: 'de',
        html: '<p>Hello {{ name }}</p>',
      })
      expect(await service.historyEntry('999999')).toBeUndefined()
      expect(await service.historyEntry('1 OR 1=1')).toBeUndefined()
    })
  })

  it('resolves through the locale chain: team version, then default, per locale', async () => {
    const t = await mailApp({ engine, settings: { locales: ['en', 'de', 'de-AT', 'fr'] } })
    await t.as(undefined, async (service) => {
      expect(await service.resolve(welcome, 'de-AT')).toMatchObject({
        locale: 'de',
        source: 'default',
      })
      expect(await service.resolve(welcome, 'fr')).toMatchObject({
        locale: 'en',
        source: 'default',
      })
      expect(await service.resolve(welcome)).toMatchObject({ locale: 'en', source: 'default' })
      await service.save(
        'account.welcome',
        'de-AT',
        { parts: PARTS, baseVersion: undefined, publish: true },
        null,
      )
      expect(await service.resolve(welcome, 'de-AT')).toMatchObject({
        locale: 'de-AT',
        source: 'custom',
        version: 1,
      })
    })
  })

  it('falls back to the default when a published version no longer fits the code', async () => {
    const t = await mailApp({ engine })
    await t.as(undefined, async (service) => {
      await save(service, PARTS, { publish: true })
    })
    await t.raw(sql`UPDATE mail_template_versions SET subject = 'Hi {{ removed }}'`)
    await t.as(undefined, async (service) => {
      expect(await service.resolve(welcome, 'en')).toMatchObject({ source: 'default' })
      expect(t.logger.messages('warn')).toContain(
        'mail-templates: the published version no longer fits the template; sending the next source',
      )
      expect(await codeOf(service.publish('account.welcome', 'en', 1))).toBe(
        'mail_templates_validation_failed',
      )
      expect(
        await codeOf(service.preview('account.welcome', 'en', { kind: 'version', version: 1 })),
      ).toBe('mail_templates_validation_failed')
    })
  })

  it('keeps templates per team (tenancy)', async () => {
    const t = await mailApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (service) => {
      await save(service, PARTS, { publish: true })
    })
    await t.as(TENANT_B, async (service) => {
      expect(await service.versions('account.welcome', 'en')).toMatchObject({ data: [] })
      expect((await service.resolve(welcome, 'en')).source).toBe('default')
      expect((await service.history()).data).toEqual([])
      expect(await codeOf(service.version('account.welcome', 'en', 1))).toBe(
        'mail_templates_not_found',
      )
      // B's first version is its own version 1: no clash with A's row.
      expect((await save(service, PARTS, { baseVersion: 0 })).version).toBe(1)
    })
    await t.as(TENANT_A, async (service) => {
      expect((await service.resolve(welcome, 'en')).source).toBe('custom')
      const entries = (await service.history()).data
      expect(entries).toHaveLength(1)
      const other = await t.raw(
        sql`SELECT id FROM mail_template_versions WHERE tenant_id = ${TENANT_B}`,
      )
      expect(await service.historyEntry(String(other[0]?.['id']))).toBeUndefined()
    })
    // Without a team the system mail gets the code default, silently.
    await t.as(undefined, async (service) => {
      expect((await service.resolve(welcome, 'en')).source).toBe('default')
    })
    expect(
      t.logger
        .messages('warn')
        .filter(
          (message) => message !== 'mail-templates: test-mail limits are counted per process',
        ),
    ).toEqual([])
  })

  it('renders previews of the current wording, a version and draft parts', async () => {
    const t = await mailApp({ engine })
    await t.as(undefined, async (service) => {
      expect(await service.preview('account.welcome', 'en', { kind: 'current' })).toEqual({
        subject: 'Welcome, Ada',
        html: '<p>Hi Ada, <a href="https://example.com/start">start here</a>.</p><li>Guide</li>',
        text: 'Hi Ada, start at https://example.com/start',
        locale: 'en',
        source: 'default',
        version: null,
      })
      await save(service)
      expect(
        await service.preview('account.welcome', 'en', { kind: 'version', version: 1 }),
      ).toMatchObject({ subject: 'Hello Ada', source: 'custom', version: 1 })
      expect(
        await service.preview('account.welcome', 'en', {
          kind: 'parts',
          parts: { subject: 'Draft', html: '<p>D</p>' },
        }),
      ).toMatchObject({
        subject: 'Draft',
        text: undefined,
        source: 'draft',
      })
      expect(
        await codeOf(
          service.preview('account.welcome', 'en', { kind: 'parts', parts: { subject: 'Draft' } }),
        ),
      ).toBe('mail_templates_validation_failed')
    })
  })
})

describe('resolution when the database fails', () => {
  it('sends the code default and warns, by error name only', async () => {
    const t = await mailApp({ tables: false })
    await t.as(undefined, async (service) => {
      expect(await service.resolve(welcome, 'de')).toMatchObject({
        source: 'default',
        locale: 'de',
      })
      expect(t.logger.messages('warn')).toContain(
        'mail-templates: the custom template could not be read; sending the code default',
      )
      const entry = t.logger.entries.find((e) => e.message.startsWith('mail-templates: the custom'))
      expect(Object.keys(entry?.fields ?? {}).sort()).toEqual(['error', 'key', 'locale'])
    })
  })

  it('uses only defaults for templates that are not registered', async () => {
    const t = await mailApp({ register: false })
    await t.as(undefined, async (service) => {
      expect(await service.resolve(receipt, 'de')).toMatchObject({
        source: 'default',
        locale: 'en',
      })
      const germanOnly = (await import('../src/definition.ts')).defineMailTemplate({
        key: 'x.german',
        variables: {},
        defaults: { de: { subject: 'Hallo', html: '<p>Hallo</p>' } },
      })
      expect(await service.resolve(germanOnly, 'fr')).toMatchObject({
        locale: 'de',
        source: 'default',
      })
    })
  })

  it('names the variable when data is wrong, never the value', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      const resolved = await service.resolve(welcome, 'en')
      expect(() =>
        service.render(welcome, resolved, { ...WELCOME_DATA, startUrl: 'javascript:alert(1)' }),
      ).toThrow('Mail template account.welcome: startUrl must be a url.')
      expect(() =>
        service.render(welcome, resolved, { ...WELCOME_DATA, name: 'Ada\r\nBcc: x@y.z' }),
      ).toThrow(/line break/)
      expect(() =>
        service.render(welcome, resolved, { ...WELCOME_DATA, name: 'x'.repeat(300) }),
      ).toThrow(/longer than 255/)
    })
  })
})

describe('locales teams may edit', () => {
  it('with locales: null, only the locales a template has a code default in (bounded storage)', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      for (const locale of ['fr', 'zzz', 'en-x-aaaa'])
        await expect(
          service.save(
            'account.welcome',
            locale,
            { parts: PARTS, baseVersion: undefined, publish: false },
            null,
          ),
        ).rejects.toMatchObject({ code: 'mail_templates_not_found' })
      await expect(
        service.save(
          'account.welcome',
          'de',
          { parts: PARTS, baseVersion: undefined, publish: false },
          null,
        ),
      ).resolves.toMatchObject({ version: 1 })
      expect(await t.raw(sql`SELECT locale FROM mail_templates`)).toEqual([{ locale: 'de' }])
    })
  })
})

describe('a publish racing a prune', () => {
  it('refuses to publish a version deleted after it was read, and prune never deletes the published one', async () => {
    const t = await mailApp({ settings: { maxVersions: 2 } })
    await t.as(undefined, async (service) => {
      await service.save(
        'account.welcome',
        'en',
        { parts: PARTS, baseVersion: undefined, publish: true },
        null,
      )
      await service.save(
        'account.welcome',
        'en',
        { parts: PARTS, baseVersion: undefined, publish: false },
        null,
      )
      // Someone published v1 behind this save's back: the prune re-reads and keeps it.
      await t.raw(sql`UPDATE mail_templates SET published_version = 1`)
      await service.save(
        'account.welcome',
        'en',
        { parts: PARTS, baseVersion: undefined, publish: false },
        null,
      )
      const versions = await t.raw(sql`SELECT version FROM mail_template_versions ORDER BY version`)
      expect(versions.map((row) => Number(row['version']))).toEqual([1, 3])
      await t.raw(sql`DELETE FROM mail_template_versions WHERE version = 1`)
      await expect(service.publish('account.welcome', 'en', 1)).rejects.toMatchObject({
        code: 'mail_templates_not_found',
      })
    })
  })
})
