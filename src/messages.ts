/**
 * The package's screen labels as a message catalog (RFC-0003): `mail-templates.*` keys that the
 * framework resolves per request in the request's locale. An app rewords any of them by defining
 * the same key in its own catalog; package catalogs only fill keys the app doesn't define.
 *
 * @module
 */
import { defineMessages, type MessageCatalog } from '@strutvane/framework/core'

/**
 * The English texts, key → text.
 *
 * @example
 * MAIL_TEMPLATES_MESSAGES['mail-templates.screen.title'] // 'Mail templates'
 */
export const MAIL_TEMPLATES_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  'mail-templates.screen.title': 'Mail templates',
  'mail-templates.screen.description': 'Every saved version of your team’s mail templates.',
  'mail-templates.screen.group': 'Settings',
  'mail-templates.editor.title': 'Edit mail templates',
  'mail-templates.editor.description':
    'Reword the mails the app sends, per language, with preview and a test send.',
  'mail-templates.column.time': 'Saved',
  'mail-templates.column.key': 'Template',
  'mail-templates.column.locale': 'Language',
  'mail-templates.column.version': 'Version',
  'mail-templates.column.subject': 'Subject',
  'mail-templates.column.published': 'Published',
  'mail-templates.column.author': 'Saved by',
  'mail-templates.filter.key': 'Template',
  'mail-templates.filter.locale': 'Language',
  'mail-templates.tab.all': 'All versions',
  'mail-templates.tab.published': 'Published',
  'mail-templates.field.subject': 'Subject',
  'mail-templates.field.text': 'Text part',
  'mail-templates.field.html': 'HTML part',
  'mail-templates.link.same_template': 'Same template',
})

/**
 * The catalog in the framework's form, for `app.addMessages(MAIL_TEMPLATES_MESSAGES_EN)` (the
 * provider does this).
 *
 * @example
 * app.addMessages(MAIL_TEMPLATES_MESSAGES_EN)
 */
export const MAIL_TEMPLATES_MESSAGES_EN: MessageCatalog = defineMessages('en', {
  ...MAIL_TEMPLATES_MESSAGES,
})
