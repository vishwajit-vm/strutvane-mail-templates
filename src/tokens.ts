/**
 * The container token of the mail-templates service (the integration map's "container tokens"
 * connection): the provider binds it; `mailTemplates()` and `TemplatedMailable` resolve it.
 *
 * @module
 */
import { type Token, token } from '@strutvane/framework/core'
import type { MailTemplateService } from './service.ts'

/**
 * The token of the app's {@link MailTemplateService}.
 *
 * @example
 * app.make(MailTemplateServiceToken).register(welcome)
 */
export const MailTemplateServiceToken: Token<MailTemplateService> = token<MailTemplateService>(
  'strutvane.mail-templates.service',
)
