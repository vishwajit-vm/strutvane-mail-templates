/**
 * `TemplatedMailable` through the framework's real mail pipeline (the mail fake records the
 * encoded message): team versions, locales, the envelope, one resolution per mail, data errors,
 * and the standalone path without an app.
 */
import { MailManagerToken } from '@strutvane/framework'
import { describe, expect, it } from 'vitest'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError } from '../src/errors.ts'
import { mailTemplates } from '../src/mail-templates.ts'
import { TemplatedMailable } from '../src/mailable.ts'
import { mailApp, TENANT_A, WELCOME_DATA, welcome } from './helpers/app.ts'

const PARTS = {
  subject: 'Hello {{ name }}',
  html: '<p>Hello {{ name }}</p>',
  text: 'Hello {{ name }}',
}

describe('TemplatedMailable', () => {
  it('sends the code default, rendered and escaped, with the envelope it was given', async () => {
    const t = await mailApp()
    await t.app.run(async () => {
      const mail = new TemplatedMailable(
        welcome,
        { ...WELCOME_DATA, name: '<Grace & co>' },
        { envelope: { replyTo: 'help@example.com' } },
      )
      await t.app.make(MailManagerToken).to('grace@example.com').send(mail)
    })
    const [sent] = t.mail.sentOf(TemplatedMailable)
    expect(sent?.message.subject).toBe('Welcome, <Grace & co>')
    expect(sent?.message.html).toBe(
      '<p>Hi &lt;Grace &amp; co&gt;, <a href="https://example.com/go">start here</a>.</p><li>One</li>',
    )
    expect(sent?.message.text).toBe('Hi <Grace & co>, start at https://example.com/go')
    expect(JSON.stringify(sent?.message.replyTo ?? sent?.message)).toContain('help@example.com')
  })

  it('sends the team’s published version in the recipient’s locale', async () => {
    const t = await mailApp({ tenancy: true })
    await t.as(TENANT_A, (service) =>
      service.save(
        'account.welcome',
        'de',
        { parts: PARTS, baseVersion: undefined, publish: true },
        null,
      ),
    )
    await t.app.run(async () => {
      const { runWithTenant } = await import('@strutvane/framework/database')
      await runWithTenant(TENANT_A, () =>
        t.app
          .make(MailManagerToken)
          .to('a@example.com')
          .send(new TemplatedMailable(welcome, WELCOME_DATA, { locale: 'de-AT' })),
      )
      await t.app
        .make(MailManagerToken)
        .to('b@example.com')
        .send(new TemplatedMailable(welcome, WELCOME_DATA, { locale: 'de' }))
    })
    const [team, system] = t.mail.sentOf(TemplatedMailable)
    expect(team?.message.subject).toBe('Hello Grace')
    expect(system?.message.subject).toBe('Willkommen, Grace')
    expect(system?.message.text).toBeUndefined()
  })

  it('resolves once, so subject and body always come from the same version', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      const mail = new TemplatedMailable(welcome, WELCOME_DATA)
      const envelope = await mail.envelope()
      await service.save(
        'account.welcome',
        'en',
        { parts: PARTS, baseVersion: undefined, publish: true },
        null,
      )
      const content = await mail.content()
      expect(envelope.subject).toBe('Welcome, Grace')
      expect(String(content.html)).toContain('Hi Grace')
      expect(await mail.rendered()).toBe(await mail.rendered())
    })
  })

  it('refuses data of the wrong kind, naming the variable', async () => {
    const t = await mailApp()
    await t.app.run(async () => {
      const bad = new TemplatedMailable(welcome, {
        ...WELCOME_DATA,
        startUrl: 'javascript:alert(1)',
      })
      await expect(t.app.make(MailManagerToken).to('x@example.com').send(bad)).rejects.toThrow(
        'startUrl must be a url',
      )
      const injected = new TemplatedMailable(welcome, {
        ...WELCOME_DATA,
        name: 'x\r\nBcc: victim@example.com',
      })
      await expect(injected.envelope()).rejects.toBeInstanceOf(MailTemplatesError)
    })
    expect(t.mail.sent).toHaveLength(0)
  })

  it('renders code defaults without an app (scripts, unit tests), quietly', async () => {
    const mail = new TemplatedMailable(welcome, WELCOME_DATA, { locale: 'pt-BR' })
    expect((await mail.envelope()).subject).toBe('Welcome, Grace')
    const german = defineMailTemplate({
      key: 'x.german',
      variables: {},
      defaults: { de: { subject: 'Hallo', html: '<p>Hallo</p>' } },
    })
    expect((await new TemplatedMailable(german, {}).envelope()).subject).toBe('Hallo')
  })

  it('mailTemplates() refuses to run when the provider is not listed', async () => {
    const t = await mailApp()
    await t.app.run(async () => {
      expect(mailTemplates().registry.get('account.welcome')).toBe(welcome)
    })
    expect(() => mailTemplates()).toThrow()
  })
})
