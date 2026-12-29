/**
 * The JSON API through a real booted Application: authentication, deny-by-default policies
 * without enumeration, tenancy, strict input, the editor flow (save, preview, publish, rollback),
 * history, and test mails (recipient policy, rate limit, sample data only, `[Test]` subject).
 */
import { describe, expect, it } from 'vitest'
import { MailTemplateTestMail } from '../src/mailable.ts'
import { actor, mailApp, TENANT_A, TENANT_B } from './helpers/app.ts'

const BASE = '/api/_mail-templates'
const ADMIN = actor('1', ['admin'])
const READER = actor('2', ['reader'])
const EDITOR = actor('3', ['reader', 'editor'])
const NOBODY = actor('4', [])
const TESTER = actor('5', ['reader', 'tester'])
const PARTS = {
  subject: 'Hello {{ name }}',
  html: '<p>Hello {{ name }}</p>',
  text: 'Hello {{ name }}',
}

describe('authentication and policies', () => {
  it('needs a signed-in user and viewAny', async () => {
    const t = await mailApp()
    expect((await t.json('GET', BASE)).body).toMatchObject({
      status: 401,
      code: 'mail_templates_unauthenticated',
    })
    expect((await t.json('GET', BASE, { actor: NOBODY })).body).toMatchObject({
      status: 403,
      code: 'mail_templates_forbidden',
    })
    expect((await t.json('GET', `${BASE}/history`, { actor: NOBODY })).status).toBe(403)
    expect((await t.json('GET', `${BASE}/history/1`, { actor: NOBODY })).status).toBe(403)
  })

  it('denies everything without a policy (deny by default)', async () => {
    const t = await mailApp({ policies: {} })
    expect((await t.json('GET', BASE, { actor: ADMIN })).status).toBe(403)
    expect((await t.json('GET', `${BASE}/account.welcome`, { actor: ADMIN })).status).toBe(404)
  })

  it('denies when the policy throws or answers anything but true', async () => {
    const t = await mailApp({
      policies: {
        MailTemplate: {
          viewAny: () => 'yes',
          view: () => {
            throw new Error('boom')
          },
        },
      },
    })
    expect((await t.json('GET', BASE, { actor: ADMIN })).status).toBe(403)
    expect((await t.json('GET', `${BASE}/account.welcome`, { actor: ADMIN })).status).toBe(404)
  })

  it('lists only templates the reader may view, and hides others behind the same 404 as unknown keys', async () => {
    const t = await mailApp()
    const list = await t.json('GET', BASE, { actor: READER })
    expect((list.body['data'] as { key: string }[]).map((item) => item.key)).toEqual([
      'account.welcome',
    ])
    const hidden = await t.json('GET', `${BASE}/billing.receipt`, { actor: READER })
    const unknown = await t.json('GET', `${BASE}/nope.key`, { actor: READER })
    const malformed = await t.json('GET', `${BASE}/NOPE`, { actor: READER })
    expect(hidden).toEqual(unknown)
    expect(malformed).toEqual(unknown)
    expect(hidden.status).toBe(404)
    for (const path of [
      '/billing.receipt/en/versions',
      '/billing.receipt/en/versions/1',
      '/account.welcome/english/versions',
      '/account.welcome/en/versions/0',
      '/account.welcome/en/versions/x',
    ])
      expect((await t.json('GET', `${BASE}${path}`, { actor: READER })).body).toEqual(unknown.body)
  })

  it('needs update to save, publish to publish, and both to save-and-publish', async () => {
    const t = await mailApp()
    const path = `${BASE}/account.welcome/en/versions`
    expect((await t.json('POST', path, { actor: READER, body: PARTS })).body).toMatchObject({
      status: 403,
      code: 'mail_templates_forbidden',
    })
    expect(
      (await t.json('POST', path, { actor: EDITOR, body: { ...PARTS, publish: true } })).status,
    ).toBe(403)
    expect((await t.json('POST', path, { actor: EDITOR, body: PARTS })).status).toBe(201)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/publish`, {
          actor: EDITOR,
          body: { version: 1 },
        })
      ).status,
    ).toBe(403)
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/unpublish`, { actor: EDITOR })).status,
    ).toBe(403)
    // A reader of billing.* can't even learn it exists by trying to write.
    expect(
      (await t.json('POST', `${BASE}/billing.receipt/en/versions`, { actor: EDITOR, body: PARTS }))
        .status,
    ).toBe(404)
  })
})

describe('the editor flow', () => {
  it('shows, saves, previews, publishes, rolls back and unpublishes', async () => {
    const t = await mailApp()
    const show = await t.json('GET', `${BASE}/account.welcome`, { actor: ADMIN })
    expect(show.status).toBe(200)
    expect(show.body['data']).toMatchObject({
      key: 'account.welcome',
      description: 'Sent right after sign-up',
    })
    const saved = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { ...PARTS, baseVersion: 0 },
    })
    expect(saved).toMatchObject({
      status: 201,
      body: { data: { version: 1, authorId: '1', published: false } },
    })
    await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { ...PARTS, subject: 'V2 {{ name }}', baseVersion: 1, publish: true },
    })
    const stale = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { ...PARTS, baseVersion: 1 },
    })
    expect(stale.body).toMatchObject({ status: 409, code: 'mail_templates_conflict' })
    const versions = await t.json('GET', `${BASE}/account.welcome/en/versions?limit=1`, {
      actor: READER,
    })
    expect(versions.body).toEqual({
      data: [expect.objectContaining({ version: 2, published: true, subject: 'V2 {{ name }}' })],
      meta: { page: { size: 1, hasMore: true, nextCursor: '2' } },
    })
    const older = await t.json('GET', `${BASE}/account.welcome/en/versions?limit=1&cursor=2`, {
      actor: READER,
    })
    expect(older.body).toMatchObject({ data: [{ version: 1 }], meta: { page: { hasMore: false } } })
    expect(
      (await t.json('GET', `${BASE}/account.welcome/en/versions/1`, { actor: READER })).body,
    ).toMatchObject({ data: { version: 1, html: '<p>Hello {{ name }}</p>' } })
    const current = await t.json('POST', `${BASE}/account.welcome/en/preview`, { actor: READER })
    expect(current.body).toMatchObject({
      data: { subject: 'V2 Ada', source: 'custom', version: 2 },
    })
    const draftBody = { subject: 'D {{ name }}', html: '<p>{{ name }}</p>' }
    // Draft parts are editing: viewing is not enough.
    const denied = await t.json('POST', `${BASE}/account.welcome/en/preview`, {
      actor: READER,
      body: draftBody,
    })
    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({ code: 'mail_templates_forbidden' })
    const draft = await t.json('POST', `${BASE}/account.welcome/en/preview`, {
      actor: EDITOR,
      body: draftBody,
    })
    expect(draft.body).toMatchObject({
      data: { subject: 'D Ada', html: '<p>Ada</p>', source: 'draft' },
    })
    const rollback = await t.json('POST', `${BASE}/account.welcome/en/publish`, {
      actor: ADMIN,
      body: { version: 1 },
    })
    expect(rollback.body).toEqual({
      data: { locale: 'en', hasDefault: true, publishedVersion: 1, latestVersion: 2 },
    })
    const unpublished = await t.json('POST', `${BASE}/account.welcome/en/unpublish`, {
      actor: ADMIN,
      body: {},
    })
    expect(unpublished.body).toMatchObject({ data: { publishedVersion: null } })
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/preview`, { actor: READER })).body,
    ).toMatchObject({ data: { source: 'default' } })
    // One info line per save, publish and unpublish: key, locale, version, actor; no wording.
    const changes = t.logger.entries.filter(
      (entry) => entry.level === 'info' && entry.message.startsWith('mail-templates: version'),
    )
    expect(changes.map((entry) => [entry.message, entry.fields])).toEqual([
      [
        'mail-templates: version saved',
        { key: 'account.welcome', locale: 'en', version: 1, actor: '1', published: false },
      ],
      [
        'mail-templates: version saved',
        { key: 'account.welcome', locale: 'en', version: 2, actor: '1', published: true },
      ],
      [
        'mail-templates: version published',
        { key: 'account.welcome', locale: 'en', version: 1, actor: '1' },
      ],
      [
        'mail-templates: version unpublished',
        { key: 'account.welcome', locale: 'en', version: null, actor: '1' },
      ],
    ])
    const logged = JSON.stringify(t.logger.entries)
    expect(logged).not.toContain('Hello')
    expect(logged).not.toContain('V2')
  })

  it('answers every validation issue with positions, and never echoes the template', async () => {
    const t = await mailApp()
    const response = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: {
        subject: 'Hi {{ nmae }}\r\nBcc: x@evil.example',
        html: '<p onclick="steal()">{{ constructor }}</p>',
        tenant_id: TENANT_B,
      },
    })
    expect(response.status).toBe(422)
    expect(response.body['code']).toBe('mail_templates_validation_failed')
    const issues = response.body['issues'] as { field: string; code: string }[]
    expect(issues.map((item) => `${item.field}:${item.code}`)).toEqual(['tenant_id:unknown_key'])
    const second = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { subject: 'Hi\r\nBcc: x@evil.example', html: '<p onclick="steal()">{{ nmae }}</p>' },
    })
    expect(
      (second.body['issues'] as { field: string; code: string }[]).map(
        (item) => `${item.field}:${item.code}`,
      ),
    ).toEqual(['subject:invalid_characters'])
    const third = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { subject: 'Hi', html: '<p onclick="steal()">{{ nmae }}</p>' },
    })
    expect((third.body['issues'] as { code: string }[]).map((item) => item.code)).toEqual([
      'unknown_variable',
    ])
    const fourth = await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { subject: 'Hi', html: '<p onclick="steal()">x</p>' },
    })
    expect((fourth.body['issues'] as { code: string }[]).map((item) => item.code)).toEqual([
      'unsafe_html',
    ])
    expect(JSON.stringify([response.body, second.body, third.body, fourth.body])).not.toMatch(
      /steal|evil/,
    )
  })

  it('refuses unknown query parameters, malformed bodies and non-JSON', async () => {
    const t = await mailApp()
    expect((await t.json('GET', `${BASE}?x=1`, { actor: ADMIN })).body).toMatchObject({
      status: 400,
      code: 'mail_templates_invalid_query',
    })
    expect(
      (await t.json('GET', `${BASE}/account.welcome/en/versions?limit=500`, { actor: ADMIN }))
        .status,
    ).toBe(400)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/publish`, {
          actor: ADMIN,
          body: { version: '1' },
        })
      ).status,
    ).toBe(422)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/publish`, {
          actor: ADMIN,
          body: { version: 7 },
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/unpublish`, {
          actor: ADMIN,
          body: { x: 1 },
        })
      ).status,
    ).toBe(422)
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/versions`, { actor: ADMIN, body: [] }))
        .status,
    ).toBe(422)
    const malformed = await t.call('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      raw: '{nope',
    })
    expect(malformed.status).toBe(400)
    const pollution = await t.call('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      raw: '{"__proto__":{"admin":true},"subject":"x","html":"y"}',
    })
    expect(pollution.status).toBe(400)
    const text = await t.call('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      raw: 'subject=x',
      headers: { 'content-type': 'text/plain' },
    })
    expect(text.status).toBe(415)
  })

  it('sends safe headers on every answer', async () => {
    const t = await mailApp()
    const response = await t.call('GET', BASE, { actor: ADMIN })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  })

  it('answers 503 when the tables are missing, logging the error name only', async () => {
    const t = await mailApp({ tables: false })
    expect((await t.json('GET', BASE, { actor: ADMIN })).body).toMatchObject({
      status: 503,
      code: 'mail_templates_unavailable',
    })
    expect(t.logger.messages('warn')).toContain('mail-templates: a request failed')
    // The preview still works from code defaults: resolution never fails for a database problem.
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/preview`, { actor: ADMIN })).body,
    ).toMatchObject({ data: { source: 'default' } })
  })

  it('serves only the locales the app allows', async () => {
    const t = await mailApp({ settings: { locales: ['en', 'de'] } })
    expect(
      (await t.json('POST', `${BASE}/account.welcome/fr/versions`, { actor: ADMIN, body: PARTS }))
        .status,
    ).toBe(404)
    expect(
      (await t.json('POST', `${BASE}/account.welcome/de/versions`, { actor: ADMIN, body: PARTS }))
        .status,
    ).toBe(201)
  })
})

describe('tenancy', () => {
  it('needs a team, and keeps each team’s versions apart', async () => {
    const t = await mailApp({ tenancy: true })
    expect((await t.json('GET', BASE, { actor: ADMIN })).body).toMatchObject({
      status: 403,
      code: 'mail_templates_tenant_required',
    })
    const a = actor('1', ['admin'], TENANT_A)
    const b = actor('9', ['admin'], TENANT_B)
    await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: a,
      body: { ...PARTS, publish: true },
    })
    expect(
      (await t.json('GET', `${BASE}/account.welcome/en/versions/1`, { actor: b })).status,
    ).toBe(404)
    expect((await t.json('GET', `${BASE}/history`, { actor: b })).body).toMatchObject({ data: [] })
    const history = await t.json('GET', `${BASE}/history`, { actor: a })
    const id = (history.body['data'] as { id: number }[])[0]?.id
    expect((await t.json('GET', `${BASE}/history/${String(id)}`, { actor: b })).status).toBe(404)
    expect((await t.json('GET', `${BASE}/history/${String(id)}`, { actor: a })).body).toMatchObject(
      { data: { key: 'account.welcome', version: 1 } },
    )
    expect(
      (await t.json('POST', `${BASE}/account.welcome/en/preview`, { actor: b })).body,
    ).toMatchObject({ data: { source: 'default' } })
  })
})

describe('history', () => {
  it('pages newest first with filters and hides templates the reader may not view', async () => {
    const t = await mailApp()
    await t.json('POST', `${BASE}/account.welcome/en/versions`, {
      actor: ADMIN,
      body: { ...PARTS, publish: true },
    })
    await t.json('POST', `${BASE}/billing.receipt/en/versions`, {
      actor: ADMIN,
      body: { subject: 'R', html: '<p>R</p>' },
    })
    await t.json('POST', `${BASE}/account.welcome/de/versions`, { actor: ADMIN, body: PARTS })
    const admin = await t.json('GET', `${BASE}/history?limit=2`, { actor: ADMIN })
    expect(
      (admin.body['data'] as { key: string; locale: string }[]).map(
        (entry) => `${entry.key}/${entry.locale}`,
      ),
    ).toEqual(['account.welcome/de', 'billing.receipt/en'])
    expect(admin.body['meta']).toMatchObject({ page: { size: 2, hasMore: true } })
    const reader = await t.json('GET', `${BASE}/history`, { actor: READER })
    expect((reader.body['data'] as { key: string }[]).map((entry) => entry.key)).toEqual([
      'account.welcome',
      'account.welcome',
    ])
    const published = await t.json('GET', `${BASE}/history?published=true&key=&locale=`, {
      actor: READER,
    })
    expect((published.body['data'] as { locale: string }[]).map((entry) => entry.locale)).toEqual([
      'en',
    ])
    const billingId = (admin.body['data'] as { id: number }[])[1]?.id
    expect(
      (await t.json('GET', `${BASE}/history/${String(billingId)}`, { actor: READER })).status,
    ).toBe(404)
    expect((await t.json('GET', `${BASE}/history/abc`, { actor: READER })).status).toBe(404)
    expect((await t.json('GET', `${BASE}/history?cursor=abc`, { actor: READER })).status).toBe(400)
  })
})

describe('test mails', () => {
  it('sends the current wording with sample data and a [Test] subject', async () => {
    const t = await mailApp()
    const response = await t.json('POST', `${BASE}/account.welcome/en/test`, {
      actor: ADMIN,
      body: { to: 'ada@example.com' },
    })
    expect(response).toMatchObject({
      status: 202,
      body: { data: { to: 'ada@example.com', subject: '[Test] Welcome, Ada', version: null } },
    })
    t.mail.assertSent(
      MailTemplateTestMail,
      (mail) => mail.hasTo('ada@example.com') && mail.message.subject === '[Test] Welcome, Ada',
    )
    const [sent] = t.mail.sentOf(MailTemplateTestMail)
    expect(sent?.message.html).toContain('Hi Ada')
    expect(sent?.message.text).toBe('Hi Ada, start at https://example.com/start')
  })

  it('sends a chosen version', async () => {
    const t = await mailApp()
    await t.json('POST', `${BASE}/account.welcome/en/versions`, { actor: ADMIN, body: PARTS })
    const response = await t.json('POST', `${BASE}/account.welcome/en/test`, {
      actor: ADMIN,
      body: { to: 'ada@example.com', version: 1 },
    })
    expect(response.body).toMatchObject({ data: { subject: '[Test] Hello Ada', version: 1 } })
  })

  it('lets the policy decide the recipient, and refuses header tricks in the address', async () => {
    const t = await mailApp()
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/test`, {
          actor: TESTER,
          body: { to: 'victim@elsewhere.test' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/test`, {
          actor: READER,
          body: { to: 'ada@example.com' },
        })
      ).status,
    ).toBe(403)
    for (const to of [
      'ada@example.com\r\nBcc: victim@elsewhere.test',
      'a@example.com, b@example.com',
      'Ada <ada@example.com>',
    ])
      expect(
        (await t.json('POST', `${BASE}/account.welcome/en/test`, { actor: TESTER, body: { to } }))
          .status,
      ).toBe(422)
    expect(
      (
        await t.json('POST', `${BASE}/account.welcome/en/test`, {
          actor: TESTER,
          body: { to: 'ada@example.com' },
        })
      ).status,
    ).toBe(202)
    expect(t.mail.sent).toHaveLength(1)
  })

  it('limits test mails per user per minute', async () => {
    const t = await mailApp({ settings: { testMailsPerMinute: 2 } })
    let n = 0
    // A different recipient each time: only the per-user limit applies.
    const send = (who = ADMIN) =>
      t.json('POST', `${BASE}/account.welcome/en/test`, {
        actor: who,
        body: { to: `ada${n++}@example.com` },
      })
    expect([(await send()).status, (await send()).status, (await send()).status]).toEqual([
      202, 202, 429,
    ])
    expect((await send()).body).toMatchObject({ code: 'mail_templates_rate_limited' })
    expect((await send(TESTER)).status).toBe(202)
    t.clock.advance(60_000)
    expect((await send()).status).toBe(202)
    expect(t.mail.sent).toHaveLength(4)
  })

  it('limits test mails per recipient across users and teams', async () => {
    const t = await mailApp({ settings: { testMailsPerMinute: 2 } })
    const send = (who: typeof ADMIN, to = 'ada@example.com') =>
      t.json('POST', `${BASE}/account.welcome/en/test`, { actor: who, body: { to } })
    expect((await send(ADMIN)).status).toBe(202)
    expect((await send(TESTER)).status).toBe(202)
    // A third user, same mailbox (the domain's case doesn't make it another one).
    const other = await send(actor('6', ['reader', 'tester']), 'ada@EXAMPLE.com')
    expect(other.status).toBe(429)
    expect(other.body).toMatchObject({ code: 'mail_templates_rate_limited' })
    // A refused mail counts against nobody: the user may still mail someone else.
    expect((await send(actor('6', ['reader', 'tester']), 'bob@example.com')).status).toBe(202)
    t.clock.advance(60_000)
    expect((await send(ADMIN)).status).toBe(202)
    expect(t.mail.sent).toHaveLength(4)
  })

  it('does not log the recipient', async () => {
    const t = await mailApp()
    await t.json('POST', `${BASE}/account.welcome/en/test`, {
      actor: ADMIN,
      body: { to: 'ada@example.com' },
    })
    expect(JSON.stringify(t.logger.entries)).not.toContain('ada@example.com')
    expect(
      t.logger.entries.find((entry) => entry.message === 'mail-templates: test mail sent')?.fields,
    ).toEqual({ key: 'account.welcome', locale: 'en', version: null, actor: '1' })
  })
})

describe('routes off', () => {
  it('serves no API when routes is false', async () => {
    const t = await mailApp({ settings: { routes: false } })
    expect((await t.call('GET', BASE, { actor: ADMIN })).status).toBe(404)
  })
})
