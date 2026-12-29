/**
 * RFC-0036 §17 follow-ups adopted at acceptance (hub#89, decision #172): `allowHttp`, test-mail
 * limits in the framework's rate-limit store, the installer's refusals, the tenancy mismatch, and
 * messages from the `mail-templates.*` catalog. One `describe` per follow-up.
 */
import { trustedHtml } from '@strutvane/framework'
import { describe, expect, it } from 'vitest'
import { compileParts, renderCompiled } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError } from '../src/errors.ts'
import { sanitizeHtml } from '../src/html/sanitize.ts'
import { resolveSettings } from '../src/settings.ts'
import { checkData, sampleProblem, urlValue, type Variables } from '../src/variables.ts'
import { mailApp, WELCOME_DATA, welcome } from './helpers/app.ts'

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
