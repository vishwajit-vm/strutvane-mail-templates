/**
 * Mailables that send a template: {@link TemplatedMailable} for real mails, and
 * {@link MailTemplateTestMail} for the editor's test button.
 *
 * **Resolution happens once per send:** the framework calls `envelope()` and then `content()`;
 * both read the same resolved template and rendering (one promise), so the subject and the body
 * always come from the same version, even if a team publishes in between. The rendering is kept
 * for the current tenant only: the same object sent again under another tenant (a loop over
 * teams, a reused instance) resolves that team's template afresh, never the first team's.
 *
 * **Where the framework's own templating stays out:** `content()` returns finished text and HTML
 * without `with`, so the framework sends them as they are (its `{{ }}` placeholders never run on
 * a team's text). The HTML is `trustedHtml()` because this package rendered and sanitised it.
 *
 * Without the provider (the package not installed, or a unit test without an app) the code
 * default in the requested locale (or the fallback chain to `en`) is sent.
 *
 * @module
 */
import {
  app,
  Mailable,
  type MailContent,
  type MailEnvelope,
  trustedHtml,
} from '@strutvane/framework'
import { currentTenant } from '@strutvane/framework/database'
import type { RenderedMail } from './compose.ts'
import type { MailTemplateDefinition } from './definition.ts'
import { englishText, testSubject } from './messages.ts'
import { MailTemplateService } from './service.ts'
import { resolveSettings } from './settings.ts'
import { MailTemplateServiceToken } from './tokens.ts'
import type { TemplateDataOf, Variables } from './variables.ts'

/**
 * Options of a {@link TemplatedMailable}.
 *
 * @example
 * const options: TemplatedMailOptions = { locale: 'de', envelope: { replyTo: 'support@example.com' } }
 */
export interface TemplatedMailOptions {
  /** The recipient's locale (`de`, `pt-BR`); default: the app's `defaultLocale`. */
  readonly locale?: string
  /** Envelope fields besides the subject (From, Reply-To, recipients, headers). */
  readonly envelope?: Omit<MailEnvelope, 'subject'>
}

/**
 * A mail rendered from a template (see the module docs).
 *
 * @example
 * await Mail.to(user.email).send(new TemplatedMailable(welcome, { name: user.name, startUrl }, { locale: user.locale }))
 *
 * // or as a class of its own
 * class WelcomeMail extends TemplatedMailable<typeof welcome> {
 *   constructor(user: User) { super(welcome, { name: user.name, startUrl: user.startUrl }) }
 * }
 */
export class TemplatedMailable<
  TDefinition extends MailTemplateDefinition<Variables> = MailTemplateDefinition,
> extends Mailable {
  /** The template this mail sends. */
  readonly definition: TDefinition
  /** The data, as passed (checked when the mail is rendered). */
  readonly data: TDefinition extends MailTemplateDefinition<infer TVariables>
    ? TemplateDataOf<TVariables>
    : never
  readonly options: TemplatedMailOptions
  #rendered:
    | { readonly tenant: string | undefined; readonly mail: Promise<RenderedMail> }
    | undefined

  constructor(
    definition: TDefinition,
    data: TDefinition extends MailTemplateDefinition<infer TVariables>
      ? TemplateDataOf<TVariables>
      : never,
    options: TemplatedMailOptions = {},
  ) {
    super()
    this.definition = definition
    this.data = data
    this.options = options
  }

  override async envelope(): Promise<MailEnvelope> {
    const rendered = await this.rendered()
    return { ...this.options.envelope, subject: rendered.subject }
  }

  override async content(): Promise<MailContent> {
    const rendered = await this.rendered()
    return {
      html: trustedHtml(rendered.html),
      ...(rendered.text === undefined ? {} : { text: rendered.text }),
    }
  }

  /**
   * The rendered mail: resolved and rendered once per tenant; later calls under the same tenant
   * share the result.
   *
   * @throws MailTemplatesError `mail_templates_render_failed` for data of the wrong kind
   * @example
   * (await mail.rendered()).subject
   */
  rendered(): Promise<RenderedMail> {
    const tenant = currentTenant()
    const kept = this.#rendered
    if (kept !== undefined && kept.tenant === tenant) return kept.mail
    const mail = currentService().renderMail(this.definition, this.options.locale, this.data)
    this.#rendered = { tenant, mail }
    return mail
  }
}

/**
 * A test mail from the editor: an already rendered template (sample data), with a test prefix
 * before its subject so nobody mistakes it for a real one (`mail-templates.test.prefix`,
 * `[Test]` in English; the API renders it in the template's locale and passes it in). Exported
 * so an app's mail tests can `assertSent(MailTemplateTestMail)`.
 *
 * @example
 * await mailer.to('ada@example.com').send(new MailTemplateTestMail('account.welcome', rendered))
 */
export class MailTemplateTestMail extends Mailable {
  readonly key: string
  readonly mail: RenderedMail
  /** The subject sent: the rendered subject with the test prefix. */
  readonly subject: string

  constructor(
    key: string,
    mail: RenderedMail,
    subject: string = testSubject(englishText, mail.subject),
  ) {
    super()
    this.key = key
    this.mail = mail
    this.subject = subject
  }

  override envelope(): MailEnvelope {
    return { subject: this.subject }
  }

  override content(): MailContent {
    return {
      html: trustedHtml(this.mail.html),
      ...(this.mail.text === undefined ? {} : { text: this.mail.text }),
    }
  }
}

/** The app's service, or one with default settings and no stored templates. */
function currentService(): MailTemplateService {
  try {
    const container = app().container
    if (container.has(MailTemplateServiceToken)) return container.make(MailTemplateServiceToken)
  } catch {
    // No application is running (a script or unit test): only code defaults are available.
  }
  return standalone
}

const quiet = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
  child: () => quiet,
  isLevelEnabled: () => false,
  flush: async () => undefined,
}

/** Default settings, an empty registry: `resolve()` never reaches the database. */
const standalone = new MailTemplateService(resolveSettings(undefined), { logger: () => quiet })
