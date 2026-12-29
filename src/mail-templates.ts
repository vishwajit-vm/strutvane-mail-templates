/**
 * `mailTemplates()`: the app's mail-templates service, from the current application.
 *
 * @module
 */
import { app } from '@strutvane/framework'
import { MailTemplatesError } from './errors.ts'
import type { MailTemplateService } from './service.ts'
import { MailTemplateServiceToken } from './tokens.ts'

/**
 * The service of the running app (register templates in a provider's `boot()`).
 *
 * @throws MailTemplatesError `mail_templates_not_installed` when the provider isn't listed
 * @example
 * // app/providers/app.provider.ts
 * override boot(): void {
 *   mailTemplates().register(welcome)
 * }
 */
export function mailTemplates(): MailTemplateService {
  const container = app().container
  if (!container.has(MailTemplateServiceToken))
    throw new MailTemplatesError('mail_templates_not_installed')
  return container.make(MailTemplateServiceToken)
}
