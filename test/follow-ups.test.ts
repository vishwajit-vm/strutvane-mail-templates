/**
 * RFC-0036 §17 follow-ups adopted at acceptance (hub#89, decision #172): `allowHttp`, test-mail
 * limits in the framework's rate-limit store, the installer's refusals, the tenancy mismatch, and
 * messages from the `mail-templates.*` catalog. One `describe` per follow-up.
 */
import { trustedHtml } from '@strutvane/framework'
import type { ValidationIssue } from '@strutvane/framework/contracts'
import {
  createMessages,
  defineMessages,
  ErrorRegistryToken,
  StrutvaneError,
  toProblem,
} from '@strutvane/framework/core'
import { runWithTenant } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { compileParts, renderCompiled } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import {
  invalid,
  issue,
  localizeIssue,
  MailTemplatesError,
  PROBLEMS,
  problemKey,
  registerMailTemplatesErrors,
} from '../src/errors.ts'
import { sanitizeHtml } from '../src/html/sanitize.ts'
import { problem, problemFrom, problemType } from '../src/http/respond.ts'
import { MailTemplateTestMail } from '../src/mailable.ts'
import {
  createTranslator,
  MAIL_TEMPLATES_MESSAGES,
  MAIL_TEMPLATES_MESSAGES_EN,
  MAX_TEST_PREFIX,
  testSubject,
} from '../src/messages.ts'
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
    // Logged once per process, not once per request.
    expect(
      t.logger
        .messages('warn')
        .filter((line) => line === 'mail-templates: a team is current but tenancy reads as off'),
    ).toHaveLength(1)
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

describe('follow-up 1: every user-facing text is a mail-templates.* catalog key', () => {
  const BASE = '/api/_mail-templates'
  const de = (entries: Record<string, string>) =>
    createMessages({ package: [MAIL_TEMPLATES_MESSAGES_EN, defineMessages('de', entries)] })

  it('has a title and a hint per code, a message per issue code, and only mail-templates.* keys', () => {
    for (const key of Object.keys(MAIL_TEMPLATES_MESSAGES)) expect(key).toMatch(/^mail-templates\./)
    for (const code of Object.keys(PROBLEMS) as (keyof typeof PROBLEMS)[]) {
      expect(MAIL_TEMPLATES_MESSAGES[problemKey(code, 'title')]).toBe(PROBLEMS[code].title)
      expect(MAIL_TEMPLATES_MESSAGES[problemKey(code, 'hint')]).toBe(PROBLEMS[code].hint)
    }
    // No catalog text holds a literal brace: the template syntax comes in as {open}/{close}.
    for (const text of Object.values(MAIL_TEMPLATES_MESSAGES))
      expect(text.replace(/\{[a-z]+\}/gi, '')).not.toMatch(/[{}]/)
    expect(issue([], 'unclosed_tag', { line: 1, column: 2 }).message).toBe(
      'A {{ at line 1, column 2 is never closed with }}.',
    )
  })

  it('renders problems, details, hints and issues through the app’s catalogs', () => {
    const t = createTranslator(() =>
      de({
        'mail-templates.problem.mail_templates_validation_failed.title': 'Ungültig',
        'mail-templates.problem.mail_templates_validation_failed.hint': 'Bitte korrigieren.',
        'mail-templates.issue.too_long': '{attribute}: höchstens {max} Zeichen.',
        'mail-templates.attribute.subject': 'Betreff',
        'mail-templates.query.whole': '{name}: ganze Zahl von {min} bis {max}.',
      }),
    )
    const tde: typeof t = (key, params, locale) => t(key, params, locale ?? 'de')
    const error = invalid([issue(['subject'], 'too_long', { max: 255 }, 'subject')])
    // The thrown error keeps English for logs.
    expect(error.issues[0]?.message).toBe('The subject may have at most 255 characters.')
    const localized = localizeIssue(error.issues[0] as ValidationIssue, tde)
    expect(localized.message).toBe('Betreff: höchstens 255 Zeichen.')
    expect(localized.params).toEqual({ max: 255 })
    const query = new MailTemplatesError('mail_templates_invalid_query', {
      detail: { key: 'mail-templates.query.whole', params: { name: 'limit', min: 1, max: 100 } },
    })
    expect(query.message).toBe('limit must be a whole number from 1 to 100.')
    expect(tde(query.detail?.key ?? '', query.detail?.params)).toBe(
      'limit: ganze Zahl von 1 bis 100.',
    )
    // A key the app's catalog lacks falls back to the package's English text.
    expect(tde('mail-templates.problem.mail_templates_not_found.title')).toBe('Not found')
    // A resolver that throws, or none, falls back too.
    const broken = createTranslator(() => {
      throw new Error('no messages')
    })
    expect(broken('mail-templates.tab.all')).toBe('All versions')
    expect(createTranslator(() => undefined)('mail-templates.test.prefix')).toBe('[Test]')
  })

  it('types every problem the way the framework does, never about:blank (A-03)', async () => {
    for (const code of Object.keys(PROBLEMS) as (keyof typeof PROBLEMS)[]) {
      const framework = toProblem(new StrutvaneError(code)).type
      expect(problemType(code)).toBe(framework)
      expect(((await problem(code).json()) as { type: string }).type).toBe(framework)
      const thrown = (await problemFrom(new MailTemplatesError(code)).json()) as { type: string }
      expect(thrown.type).toBe(framework)
    }
  })

  it('answers a problem from the catalog, without the English message of the error', async () => {
    const t = createTranslator(() =>
      de({ 'mail-templates.problem.mail_templates_unavailable.title': 'Nicht verfügbar' }),
    )
    const tde: typeof t = (key, params) => t(key, params, 'de')
    const error = new MailTemplatesError('mail_templates_unavailable', {
      message: 'internal English detail for the log',
      hintKey: 'mail-templates.problem.tenancy_off.hint',
    })
    const body = (await problemFrom(error, tde).json()) as Record<string, unknown>
    expect(body).toEqual({
      type: 'https://strutvane.dev/errors/mail-templates-unavailable',
      title: 'Nicht verfügbar',
      status: 503,
      code: 'mail_templates_unavailable',
      hint: MAIL_TEMPLATES_MESSAGES['mail-templates.problem.tenancy_off.hint'],
    })
    expect(JSON.stringify(body)).not.toContain('internal English')
    expect(await problem('mail_templates_forbidden', tde).json()).toMatchObject({
      title: 'Not allowed',
    })
  })

  it('answers an invalid query with its detail from the catalog', async () => {
    const t = await mailApp()
    const response = await t.json('GET', `${BASE}/history?limit=0`, {
      actor: actor('1', ['admin']),
    })
    expect(response.body).toMatchObject({
      status: 400,
      code: 'mail_templates_invalid_query',
      detail: 'limit must be a whole number from 1 to 100.',
    })
  })

  it('registers its codes with the framework’s error registry', async () => {
    const t = await mailApp()
    const registry = t.app.make(ErrorRegistryToken)
    for (const [code, entry] of Object.entries(PROBLEMS))
      expect(registry.get(code)).toMatchObject({
        status: entry.status,
        title: entry.title,
        owner: '@strutvane/mail-templates',
      })
    // Registering twice (a second provider instance) is not an error.
    expect(() => registerMailTemplatesErrors(registry)).not.toThrow()
  })

  it('puts the test prefix in the template’s locale, outside any formatter', async () => {
    const t = await mailApp({
      beforeBoot: (app) =>
        app.addMessages(defineMessages('de', { 'mail-templates.test.prefix': '[Probe]' })),
    })
    const admin = actor('1', ['admin'])
    // A subject holding message syntax stays as written: it is never formatted.
    await t.json('POST', `${BASE}/account.welcome/de/versions`, {
      actor: admin,
      body: { subject: 'Hallo {name} {{ name }}', html: '<p>Hallo</p>', publish: true },
    })
    const german = await t.json('POST', `${BASE}/account.welcome/de/test`, {
      actor: admin,
      body: { to: 'ada@example.com' },
    })
    expect(german.body).toMatchObject({ data: { subject: '[Probe] Hallo {name} Ada' } })
    const english = await t.json('POST', `${BASE}/account.welcome/en/test`, {
      actor: admin,
      body: { to: 'ada@example.com' },
    })
    expect(english.body).toMatchObject({ data: { subject: '[Test] Welcome, Ada' } })
    expect(t.mail.sentOf(MailTemplateTestMail).map((sent) => sent.message.subject)).toEqual([
      '[Probe] Hallo {name} Ada',
      '[Test] Welcome, Ada',
    ])
  })

  it('keeps control characters out of a catalog prefix and caps its length', () => {
    const t = (key: string) =>
      key === 'mail-templates.test.prefix' ? `[T\r\nBcc: x]${'y'.repeat(80)}` : ''
    const subject = testSubject(t, 'Hello')
    expect(subject).not.toMatch(/[\r\n]/)
    expect(subject.startsWith('[TBcc: x]')).toBe(true)
    expect([...subject.slice(0, subject.length - ' Hello'.length)]).toHaveLength(MAX_TEST_PREFIX)
    expect(testSubject(() => '\u0007 ', 'Hello')).toBe('Hello')
  })
})
