/**
 * RFC-0036 §17 follow-ups adopted at acceptance (hub#89, decision #172): `allowHttp`, test-mail
 * limits in the framework's rate-limit store, the installer's refusals, the tenancy mismatch, and
 * messages from the `mail-templates.*` catalog. One `describe` per follow-up.
 */
import { trustedHtml } from '@strutvane/framework'
import { runWithTenant } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { compileParts, renderCompiled } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError } from '../src/errors.ts'
import { sanitizeHtml } from '../src/html/sanitize.ts'
import { resolveSettings } from '../src/settings.ts'
import { checkData, sampleProblem, urlValue, type Variables } from '../src/variables.ts'
import { actor, mailApp, TENANT_A, WELCOME_DATA, welcome } from './helpers/app.ts'

const VARS = {
  name: { kind: 'text', sample: 'Ada' },
  link: { kind: 'url', sample: 'https://example.com/start' },
  banner: { kind: 'html', sample: '<b>new</b>' },
} as const satisfies Variables

const LIMITS = { maxTemplateBytes: 10_000, maxRenderedBytes: 100_000 }
const HTTP = { ...LIMITS, allowHttp: true }

function codes(html: string, limits: Parameters<typeof compileParts>[2] = LIMITS): string[] {
  const result = compileParts(VARS, { subject: 'Hi', html }, limits)
  return result.ok ? [] : result.issues.map((item) => item.code)
}

describe('follow-up 5: http: is refused unless allowHttp', () => {
  it('defaults to false and is validated', () => {
    expect(resolveSettings({}).allowHttp).toBe(false)
    expect(resolveSettings({ allowHttp: true }).allowHttp).toBe(true)
    expect(() => resolveSettings({ allowHttp: 'yes' })).toThrow(/allowHttp/)
  })

  it('sanitises http: links and images away by default, and keeps them with allowHttp', () => {
    const html = '<a href="http://example.com/">x</a><img src="http://example.com/i.png" alt="">'
    expect(sanitizeHtml(html)).toEqual({
      html: '<a>x</a><img alt="">',
      removed: ['a@href', 'img@src'],
    })
    expect(sanitizeHtml(html, { allowHttp: true })).toEqual({ html, removed: [] })
    // https, mailto and cid are unaffected.
    const safe =
      '<a href="https://example.com/">x</a><a href="mailto:a@b.c">m</a><img src="cid:logo">'
    expect(sanitizeHtml(safe).removed).toEqual([])
  })

  it('refuses http: markup and http: placeholder starts when a template is saved', () => {
    expect(codes('<p><a href="http://example.com/">x</a></p>')).toEqual(['unsafe_html'])
    expect(codes('<img src="HTTP://example.com/i.png">')).toEqual(['unsafe_html'])
    expect(codes('<a href="http://example.com/{{ name }}">x</a>')).toEqual(['url_placeholder'])
    expect(codes('<p><a href="http://example.com/">x</a></p>', HTTP)).toEqual([])
    expect(codes('<a href="http://example.com/{{ name }}">x</a>', HTTP)).toEqual([])
    expect(codes('<a href="https://example.com/{{ name }}">x</a>')).toEqual([])
  })

  it('refuses http: url values at send time, and drops http: links of html values', () => {
    expect(urlValue('http://example.com/')).toBeUndefined()
    expect(urlValue('http://example.com/', true)).toBe('http://example.com/')
    const refused = checkData(VARS, { name: 'A', link: 'http://example.com/', banner: '' }, 10)
    expect(refused).toEqual({ ok: false, problem: { variable: 'link', expected: 'url' } })
    const data = {
      name: 'A',
      link: 'https://example.com/',
      banner: trustedHtml('<a href="http://example.com/">old</a>'),
    }
    const checked = checkData(VARS, data, 10)
    if (!checked.ok) throw new Error('expected valid data')
    const compiled = compileParts(VARS, { subject: 'Hi', html: '<div>{{ banner }}</div>' }, LIMITS)
    if (!compiled.ok) throw new Error('expected a valid template')
    expect(renderCompiled(compiled.template, checked.data, LIMITS).html).toBe(
      '<div><a>old</a></div>',
    )
    expect(renderCompiled(compiled.template, checked.data, HTTP).html).toBe(
      '<div><a href="http://example.com/">old</a></div>',
    )
  })

  it('finds http: samples, top-level and in list items', () => {
    expect(sampleProblem(VARS, false)).toBeUndefined()
    const vars = {
      items: {
        kind: 'list',
        fields: { url: { kind: 'url', sample: 'https://example.com/' } },
        sample: [{ url: 'http://example.com/' }],
      },
    } as const satisfies Variables
    expect(sampleProblem(vars, false)).toEqual({ variable: 'items.url', expected: 'url' })
    expect(sampleProblem(vars, true)).toBeUndefined()
    expect(sampleProblem({ start: { kind: 'url', sample: 'http://example.com/' } }, false)).toEqual(
      { variable: 'start', expected: 'url' },
    )
  })

  it('checks code defaults against the rule when they are registered (boot)', async () => {
    const legacy = defineMailTemplate({
      key: 'legacy.link',
      description: 'A default with a plain http link',
      variables: { name: { kind: 'text', sample: 'Ada' } },
      defaults: { en: { subject: 'Hi', html: '<a href="http://example.com/">go</a>' } },
    })
    const sample = defineMailTemplate({
      key: 'legacy.sample',
      description: 'An http sample',
      variables: { start: { kind: 'url', sample: 'http://example.com/' } },
      defaults: { en: { subject: 'Hi', html: '<a href="{{ start }}">go</a>' } },
    })
    const strict = await mailApp({ register: false })
    await strict.as(undefined, async (service) => {
      expect(() => service.register(legacy)).toThrow(MailTemplatesError)
      expect(() => service.register(legacy)).toThrow(/does not fit/)
      expect(() => service.register(sample)).toThrow(/allowHttp/)
    })
    const loose = await mailApp({ register: false, settings: { allowHttp: true } })
    await loose.as(undefined, async (service) => {
      service.register(legacy)
      service.register(sample)
      expect(service.registry.get('legacy.sample')).toBeDefined()
    })
  })

  it('sends an http: value only with allowHttp', async () => {
    const data = { ...WELCOME_DATA, startUrl: 'http://example.com/go' }
    const strict = await mailApp()
    await strict.as(undefined, async (service) => {
      await expect(service.renderMail(welcome, 'en', data)).rejects.toMatchObject({
        code: 'mail_templates_render_failed',
      })
    })
    const loose = await mailApp({ settings: { allowHttp: true } })
    await loose.as(undefined, async (service) => {
      const mail = await service.renderMail(welcome, 'en', data)
      expect(mail.html).toContain('href="http://example.com/go"')
    })
  })

  it('warns once at boot when allowHttp is on outside local', async () => {
    const strict = await mailApp()
    expect(strict.logger.messages('warn')).not.toContain(
      'mail-templates: allowHttp is on outside local',
    )
    const loose = await mailApp({ settings: { allowHttp: true } })
    expect(
      loose.logger
        .messages('warn')
        .filter((message) => message === 'mail-templates: allowHttp is on outside local'),
    ).toHaveLength(1)
  })
})

describe('follow-up 6: a current team while tenancy reads as off is refused', () => {
  const BASE = '/api/_mail-templates'
  const PARTS = { subject: 'Hello {{ name }}', html: '<p>Hello {{ name }}</p>' }

  it('answers 503 to a request with a team, before any table is read', async () => {
    const t = await mailApp()
    const admin = actor('1', ['admin'])
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/versions`, { actor: admin, body: PARTS }))
        .status,
    ).toBe(201)
    // The framework only sets a team in a tenancy app; a team current around the request stands
    // for a runtime that disagrees with config/tenancy.ts.
    for (const [method, path, body] of [
      ['GET', BASE, undefined],
      ['GET', `${BASE}/account.welcome/en/versions`, undefined],
      ['POST', `${BASE}/account.welcome/en/preview`, PARTS],
      ['POST', `${BASE}/account.welcome/en/versions`, PARTS],
    ] as const) {
      const response = await runWithTenant(TENANT_A, () =>
        t.json(method, path, { actor: admin, ...(body === undefined ? {} : { body }) }),
      )
      expect(response.body).toMatchObject({ status: 503, code: 'mail_templates_unavailable' })
    }
    expect(t.logger.messages('warn')).toContain(
      'mail-templates: a team is current but tenancy reads as off',
    )
    // Nothing was written for the team: still one version, app-wide.
    const versions = await t.json('GET', `${BASE}/account.welcome/en/versions`, { actor: admin })
    expect(versions.body).toMatchObject({ data: [{ version: 1 }] })
  })

  it('refuses the service’s reads and writes, and sends the code default instead of app-wide wording', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      await service.save(
        'account.welcome',
        'en',
        { parts: PARTS, baseVersion: 0, publish: true },
        '1',
      )
    })
    await t.as(TENANT_A, async (service) => {
      await expect(service.list()).rejects.toMatchObject({ code: 'mail_templates_unavailable' })
      await expect(
        service.save(
          'account.welcome',
          'en',
          { parts: PARTS, baseVersion: 1, publish: false },
          '1',
        ),
      ).rejects.toMatchObject({ code: 'mail_templates_unavailable' })
      const mail = await service.renderMail(welcome, 'en', WELCOME_DATA)
      expect(mail.subject).toBe('Welcome, Grace')
    })
    await t.as(undefined, async (service) => {
      expect((await service.renderMail(welcome, 'en', WELCOME_DATA)).subject).toBe('Hello Grace')
    })
  })
})
