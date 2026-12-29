/**
 * Every text the package shows a person, as one message catalog (RFC-0003, D22): screen labels,
 * problem titles and hints, issue messages and their field labels, query errors and the test-mail
 * subject prefix. `mail-templates.*` keys, registered with `app.addMessages()` by the provider.
 * An app rewords or translates any of them by defining the same key in its own catalog (package
 * catalogs only fill keys the app doesn't define).
 *
 * Messages use the framework's syntax: `{name}` is a parameter. A message never contains a
 * literal brace: the template language's `{{` and `}}` are passed in as `{open}` and `{close}`.
 * Parameters are limits, positions and identifiers of ours: never request input, template text,
 * rendered values or recipients. Template text never reaches the framework's message formatter:
 * the template language has its own linear parser with limits (`src/template/`), and the test
 * prefix is joined to the rendered subject here, not formatted into it.
 *
 * Which locale: the request's (`currentContext().locale`) when the framework knows it, else the
 * catalog's fallback; the test-mail subject uses the template's locale (RFC-0036 §7).
 *
 * @module
 */
import {
  currentContext,
  defineMessages,
  formatMessage,
  type MessageCatalog,
  type Messages,
} from '@strutvane/framework/core'

/** The prefix every key of the package starts with. */
export const MESSAGE_PREFIX = 'mail-templates.'

/** The template language's delimiters, passed to messages as `{open}` and `{close}`. */
export const TAG_PARAMS: Readonly<Record<'open' | 'close', string>> = Object.freeze({
  open: '{{',
  close: '}}',
})

/**
 * The English texts, key → text.
 *
 * @example
 * MAIL_TEMPLATES_MESSAGES['mail-templates.screen.title'] // 'Mail templates'
 */
export const MAIL_TEMPLATES_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  // The history screen.
  'mail-templates.screen.title': 'Mail templates',
  'mail-templates.screen.description': 'Every saved version of your team’s mail templates.',
  'mail-templates.screen.group': 'Settings',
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

  // Problems: a title and how to fix it, per code (src/errors.ts).
  'mail-templates.problem.mail_templates_invalid_config.title': 'Mail templates are misconfigured',
  'mail-templates.problem.mail_templates_invalid_config.hint':
    'Fix the setting named in the message in config/mail-templates.ts.',
  'mail-templates.problem.mail_templates_not_installed.title': 'Mail templates are not installed',
  'mail-templates.problem.mail_templates_not_installed.hint':
    'List MailTemplatesServiceProvider in bootstrap/providers.ts (node strut install:mail-templates does it).',
  'mail-templates.problem.mail_templates_invalid_definition.title':
    'A mail template definition is invalid',
  'mail-templates.problem.mail_templates_invalid_definition.hint':
    'Fix the definition named in the message (its key, variables or a default part).',
  'mail-templates.problem.mail_templates_invalid_query.title': 'Invalid query parameter',
  'mail-templates.problem.mail_templates_invalid_query.hint':
    'Use only the documented parameters, each once, with the documented values.',
  'mail-templates.problem.mail_templates_validation_failed.title':
    'The mail template request is invalid',
  'mail-templates.problem.mail_templates_validation_failed.hint':
    'Fix every issue listed in issues.',
  'mail-templates.problem.mail_templates_unauthenticated.title': 'Sign in to manage mail templates',
  'mail-templates.problem.mail_templates_unauthenticated.hint':
    'Send the request as a signed-in user.',
  'mail-templates.problem.mail_templates_forbidden.title': 'Not allowed',
  'mail-templates.problem.mail_templates_forbidden.hint':
    'Ask for the permission in app/policies/mail-template.policy.ts.',
  'mail-templates.problem.mail_templates_tenant_required.title': 'Mail templates are kept per team',
  'mail-templates.problem.mail_templates_tenant_required.hint':
    'Send the request as a member of a team (tenant).',
  'mail-templates.problem.mail_templates_not_found.title': 'Not found',
  'mail-templates.problem.mail_templates_not_found.hint':
    'It does not exist, or you may not view it.',
  'mail-templates.problem.mail_templates_conflict.title': 'The template changed meanwhile',
  'mail-templates.problem.mail_templates_conflict.hint':
    'Load the latest version, apply your change to it and save again.',
  'mail-templates.problem.mail_templates_rate_limited.title': 'Too many test mails',
  'mail-templates.problem.mail_templates_rate_limited.hint':
    'Wait a minute before sending another test mail.',
  'mail-templates.problem.mail_templates_render_failed.title': 'The mail could not be rendered',
  'mail-templates.problem.mail_templates_render_failed.hint':
    'Pass a value of the declared kind for every variable of the template (the message names the variable).',
  'mail-templates.problem.mail_templates_unavailable.title': 'Mail templates are not available',
  'mail-templates.problem.mail_templates_unavailable.hint':
    'Run node strut migrate to create the mail template tables; the app log (module mail-templates) has the details.',
  'mail-templates.problem.tenancy_off.hint':
    'A team is current but tenancy is off for mail templates: turn tenancy on in config/tenancy.ts and install the tables with --tenancy.',

  // Issues of a 422 (`{attribute}` is the field's label below).
  'mail-templates.issue.invalid': 'The {attribute} is invalid.',
  'mail-templates.issue.required': 'The {attribute} is required.',
  'mail-templates.issue.invalid_type': 'The {attribute} has the wrong type.',
  'mail-templates.issue.unknown_key': 'This field is not accepted.',
  'mail-templates.issue.empty': 'The {attribute} is empty.',
  'mail-templates.issue.too_long': 'The {attribute} may have at most {max} characters.',
  'mail-templates.issue.too_large': 'The {attribute} may have at most {max} bytes.',
  'mail-templates.issue.invalid_characters':
    'The {attribute} contains control, invisible or private-use characters.',
  'mail-templates.issue.out_of_range':
    'The {attribute} must be a whole number from {min} to {max}.',
  'mail-templates.issue.invalid_email': 'The {attribute} must be one plain email address.',
  'mail-templates.issue.invalid_cursor': 'The cursor must be the next_cursor of a previous page.',
  'mail-templates.issue.unknown_version': 'This version does not exist.',
  'mail-templates.issue.mixed_body': 'Give either a version or template parts, not both.',
  'mail-templates.issue.unclosed_tag':
    'A {open} at line {line}, column {column} is never closed with {close}.',
  'mail-templates.issue.invalid_tag':
    'The tag at line {line}, column {column} is not allowed. Use {open} name {close}, {open}#name{close}, {open}^name{close}, {open}/name{close}, {open}! comment {close}, or @{open} for a literal {open}.',
  'mail-templates.issue.unknown_variable':
    'The variable {name} (line {line}, column {column}) is not declared for this mail.',
  'mail-templates.issue.section_only':
    'The variable {name} (line {line}, column {column}) is a list or a yes/no value: use it as {open}#{name}{close}…{open}/{name}{close}.',
  'mail-templates.issue.not_a_section':
    'The variable {name} (line {line}, column {column}) is not a list or a yes/no value, so it cannot open a section.',
  'mail-templates.issue.nested_list':
    'The list {name} (line {line}, column {column}) opens inside another list; lists cannot be nested.',
  'mail-templates.issue.list_in_subject':
    'The list {name} (line {line}, column {column}) cannot repeat in the subject; use it in the HTML or text part.',
  'mail-templates.issue.html_in_attribute':
    'The variable {name} (line {line}, column {column}) holds HTML and cannot stand inside an attribute.',
  'mail-templates.issue.html_in_text':
    'The variable {name} (line {line}, column {column}) holds HTML and can only be used in the HTML part.',
  'mail-templates.issue.unclosed_section':
    'The section {name} opened at line {line}, column {column} is never closed.',
  'mail-templates.issue.mismatched_section':
    'The closing tag at line {line}, column {column} does not close the open section {name}.',
  'mail-templates.issue.unexpected_close':
    'The closing tag at line {line}, column {column} has no open section.',
  'mail-templates.issue.too_deep':
    'Sections may be nested at most {max} deep (line {line}, column {column}).',
  'mail-templates.issue.too_many_tags': 'A part may have at most {max} tags.',
  'mail-templates.issue.placeholder_position':
    'The tag at line {line}, column {column} stands inside an HTML tag; placeholders may only stand in text or in a quoted attribute value.',
  'mail-templates.issue.url_placeholder':
    'The link at line {line}, column {column} must start with a full https:// address (scheme, host and a /, ? or #), mailto:, cid:, # or a url variable.',
  'mail-templates.issue.unsafe_html':
    'The HTML contains {item}, which is not allowed and would be removed.',
  'mail-templates.issue.render_too_large':
    'The rendered {attribute} would be larger than {max} bytes.',
  'mail-templates.issue.too_much_work':
    'The {attribute} repeats too much markup per list item: with {max} items a mail would take too long to render. Move markup out of the list sections or shorten them.',
  'mail-templates.issue.too_large_with_lists':
    'The {attribute} repeats too much text per list item: with {max} items its own text alone would be larger than {bytes} bytes. Move text out of the list sections or shorten them.',
  'mail-templates.issue.subject_too_long':
    'The rendered subject may have at most {max} characters.',

  // Field labels for `{attribute}`.
  'mail-templates.attribute.value': 'value',
  'mail-templates.attribute.subject': 'subject',
  'mail-templates.attribute.html': 'HTML part',
  'mail-templates.attribute.text': 'text part',
  'mail-templates.attribute.template': 'template',
  'mail-templates.attribute.mail': 'mail',
  'mail-templates.attribute.body': 'request body',
  'mail-templates.attribute.publish': 'publish flag',
  'mail-templates.attribute.version': 'version',
  'mail-templates.attribute.baseVersion': 'base version',
  'mail-templates.attribute.to': 'recipient',

  // Query parameter errors (the detail of a 400).
  'mail-templates.query.key': 'key must be a template key such as account.welcome.',
  'mail-templates.query.locale': 'locale must be a locale such as en or pt-BR.',
  'mail-templates.query.published': 'published must be true or false.',
  'mail-templates.query.cursor': 'cursor must be the nextCursor of a previous page.',
  'mail-templates.query.none': 'This route takes no query parameters.',
  'mail-templates.query.unknown': 'Unknown parameter (allowed: {allowed}).',
  'mail-templates.query.once': '{name} may be given once.',
  'mail-templates.query.whole': '{name} must be a whole number from {min} to {max}.',

  // The test mail: the prefix put before the rendered subject (with a space).
  'mail-templates.test.prefix': '[Test]',
})

/** The longest test prefix kept, in code points. */
export const MAX_TEST_PREFIX = 40

/**
 * The subject of a test mail: the catalog's prefix (in `locale`, the template's) and the rendered
 * subject, joined with a space. The subject is never passed to a message formatter.
 *
 * @example
 * testSubject(t, 'Welcome, Ada', 'en') // '[Test] Welcome, Ada'
 */
export function testSubject(t: Translate, subject: string, locale?: string): string {
  // An app's catalog could hold anything: control characters out (a subject is a header), and
  // at most 40 code points.
  const prefix = [
    ...t(`${MESSAGE_PREFIX}test.prefix`, {}, locale)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '')
      .trim(),
  ]
    .slice(0, MAX_TEST_PREFIX)
    .join('')
  return prefix === '' ? subject : `${prefix} ${subject}`
}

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

/** Message parameters: limits, positions and identifiers of ours. */
export type MessageParams = Readonly<Record<string, string | number>>

/**
 * Renders a catalog key: the app's catalogs first (its own wording or language), the English
 * catalog above otherwise.
 *
 * @example
 * const t: Translate = createTranslator(() => messages)
 * t('mail-templates.problem.mail_templates_not_found.title') // 'Not found'
 */
export type Translate = (key: string, params?: MessageParams, locale?: string) => string

/**
 * A key in English, from the catalog above (logs, errors thrown to code, and the fallback when the
 * app has no message resolver). An unknown key renders as itself: visible, never empty.
 *
 * @example
 * englishText('mail-templates.issue.too_long', { attribute: 'subject', max: 255 })
 */
export function englishText(key: string, params: MessageParams = {}): string {
  const template = MAIL_TEMPLATES_MESSAGES[key]
  return template === undefined ? key : formatMessage(template, params, 'en').text
}

/**
 * A {@link Translate} over the app's message resolver (`MessagesToken`), resolved per call. The
 * locale is the one given, else the request's, else the resolver's fallback.
 *
 * @example
 * const t = createTranslator(() => (app.container.has(MessagesToken) ? app.make(MessagesToken) : undefined))
 */
export function createTranslator(messages: () => Messages | undefined): Translate {
  return (key, params = {}, locale) => {
    let resolver: Messages | undefined
    try {
      resolver = messages()
    } catch {
      resolver = undefined
    }
    const wanted = locale ?? currentContext()?.locale
    const lookup = wanted === undefined ? {} : { locale: wanted }
    try {
      if (resolver?.has(key, lookup) === true) return resolver.format(key, params, lookup)
    } catch {
      // A broken app catalog must not break an answer: the package's own English text instead.
    }
    return englishText(key, params)
  }
}
