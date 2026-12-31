/**
 * `@strutvane/mail-templates`: editable, per-team transactional mail templates (RFC-0036).
 *
 * @example
 * import { defineMailTemplate, TemplatedMailable } from '@strutvane/mail-templates'
 *
 * export const welcome = defineMailTemplate({
 *   key: 'account.welcome',
 *   variables: { name: { kind: 'text', sample: 'Ada' }, startUrl: { kind: 'url', sample: 'https://example.com/start' } },
 *   defaults: { en: { subject: 'Welcome, {{ name }}', html: '<p>Hi {{ name }}, <a href="{{ startUrl }}">start here</a>.</p>' } },
 * })
 * await Mail.to(user.email).send(new TemplatedMailable(welcome, { name: user.name, startUrl }))
 *
 * @module
 */
export type { CompiledTemplate, PartLimits, RenderedMail, TemplateParts } from './compose.ts'
export { compileParts, renderCompiled } from './compose.ts'
export type { MailTemplateDefinition, MailTemplateInput } from './definition.ts'
export { defineMailTemplate } from './definition.ts'
export type { MailTemplatesErrorCode } from './errors.ts'
export { isMailTemplatesError, MailTemplatesError, PROBLEMS } from './errors.ts'
export type { SanitizeResult } from './html/sanitize.ts'
export { sanitizeHtml } from './html/sanitize.ts'
export type { PreviewInput, SaveInput, TestInput } from './input.ts'
export { mailTemplates } from './mail-templates.ts'
export { MailTemplateTestMail, TemplatedMailable, type TemplatedMailOptions } from './mailable.ts'
export { MAIL_TEMPLATES_MESSAGES, MAIL_TEMPLATES_MESSAGES_EN } from './messages.ts'
export {
  MAIL_TEMPLATE_TARGET,
  type MailTemplateAbility,
  type MailTemplateSubject,
} from './policy.ts'
export { MailTemplateRegistry } from './registry.ts'
export { PREVIEW_SANDBOX } from './screens.ts'
export type {
  HistoryDetail,
  HistoryEntry,
  LocaleState,
  Page,
  Preview,
  ResolvedTemplate,
  ResolveOptions,
  TemplateDetail,
  TemplateSummary,
  VariableView,
  VersionMeta,
  VersionView,
} from './service.ts'
export { MailTemplateService } from './service.ts'
export type { MailTemplatesSettings } from './settings.ts'
export { resolveSettings } from './settings.ts'
export { MailTemplateServiceToken } from './tokens.ts'
export type {
  BooleanVariable,
  FieldVariable,
  HtmlVariable,
  ListVariable,
  NumberVariable,
  TemplateDataOf,
  TextVariable,
  UrlVariable,
  VariableSpec,
  Variables,
} from './variables.ts'
