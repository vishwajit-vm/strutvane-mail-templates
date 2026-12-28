/**
 * The admin screens (RFC-0016, RFC-0036 §8), registered with the framework's screen registry for
 * `@strutvane/ui` to draw. The package ships no UI code.
 *
 * - **`mail-templates.history`** (`table-timeline` v1): every saved version of the team's
 *   templates, newest first, with filters (template, language), a "Published" tab and a detail
 *   panel showing the subject, the text part and the HTML part **as code** (never rendered as
 *   HTML in the admin). Permission `mail-templates.view`.
 * - **`mail-templates.editor`** (`template-editor` v1): the editor's entry. `@strutvane/ui` has no
 *   editor screen type yet, so today it ignores this entry (RFC-0016: unknown types are skipped);
 *   it already carries the API path so a UI that learns the type needs nothing else
 *   (RFC-0036 §10 gap 4). Permission `mail-templates.update`.
 *
 * The permissions decide who sees a screen in the sidebar; every API call still checks the
 * `MailTemplate` policy itself.
 *
 * @module
 */
import type {
  ScreenRegistration,
  ScreenText,
  TableTimelineScreen,
} from '@strutvane/framework/contracts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './service.ts'
import type { MailTemplatesSettings } from './settings.ts'

/** The package name screens are registered for (it owns the id prefix `mail-templates`). */
export const MAIL_TEMPLATES_PACKAGE = '@strutvane/mail-templates'

/** The screen ids. */
export const HISTORY_SCREEN_ID = 'mail-templates.history'
export const EDITOR_SCREEN_ID = 'mail-templates.editor'

/** The permissions the screens need. */
export const VIEW_PERMISSION = 'mail-templates.view'
export const UPDATE_PERMISSION = 'mail-templates.update'

function t(key: string): ScreenText {
  return { key }
}

/**
 * The history screen, built from the settings (endpoints under `settings.path`).
 *
 * @example
 * historyScreen(resolveSettings({})).list.endpoint // '/api/_mail-templates/history'
 */
export function historyScreen(
  settings: Pick<MailTemplatesSettings, 'path'>,
): TableTimelineScreen<ScreenText> {
  const endpoint = `${settings.path}/history`
  return {
    id: HISTORY_SCREEN_ID,
    type: 'table-timeline',
    typeVersion: 1,
    path: '/mail-templates',
    title: t('mail-templates.screen.title'),
    description: t('mail-templates.screen.description'),
    nav: { group: t('mail-templates.screen.group'), icon: 'mail', order: 40 },
    list: {
      endpoint,
      cursorParam: 'cursor',
      limitParam: 'limit',
      pageSize: { default: DEFAULT_PAGE_SIZE, max: MAX_PAGE_SIZE },
      order: 'newest-first',
    },
    rowKey: 'id',
    timeField: 'createdAt',
    columns: [
      { key: 'createdAt', label: t('mail-templates.column.time'), format: 'datetime' },
      { key: 'key', label: t('mail-templates.column.key'), format: 'code' },
      { key: 'locale', label: t('mail-templates.column.locale'), format: 'badge' },
      { key: 'version', label: t('mail-templates.column.version'), format: 'number' },
      { key: 'subject', label: t('mail-templates.column.subject'), format: 'text' },
      { key: 'published', label: t('mail-templates.column.published'), format: 'badge' },
      { key: 'authorId', label: t('mail-templates.column.author'), format: 'id' },
    ],
    tabs: [
      { id: 'all', label: t('mail-templates.tab.all'), filters: {} },
      { id: 'published', label: t('mail-templates.tab.published'), filters: { published: 'true' } },
    ],
    filters: [
      { kind: 'text', param: 'key', label: t('mail-templates.filter.key'), maxLength: 150 },
      { kind: 'text', param: 'locale', label: t('mail-templates.filter.locale'), maxLength: 35 },
      {
        kind: 'enum',
        param: 'published',
        label: t('mail-templates.tab.published'),
        options: [{ value: 'true', label: t('mail-templates.tab.published') }],
      },
    ],
    detail: {
      endpoint: `${endpoint}/{id}`,
      fields: [
        { key: 'subject', label: t('mail-templates.field.subject'), format: 'text' },
        { key: 'text', label: t('mail-templates.field.text'), format: 'code' },
        { key: 'html', label: t('mail-templates.field.html'), format: 'code' },
      ],
    },
    links: [
      {
        from: 'row',
        label: t('mail-templates.link.same_template'),
        screen: HISTORY_SCREEN_ID,
        filters: { key: '{key}', locale: '{locale}' },
      },
    ],
  }
}

/**
 * The screen registrations (history and editor).
 *
 * @example
 * for (const registration of screenRegistrations(settings)) registrar.add(registration)
 */
export function screenRegistrations(
  settings: Pick<MailTemplatesSettings, 'path'>,
): ScreenRegistration[] {
  return [
    { audience: 'any', permission: VIEW_PERMISSION, screen: historyScreen(settings) },
    {
      audience: 'any',
      permission: UPDATE_PERMISSION,
      screen: {
        id: EDITOR_SCREEN_ID,
        type: 'template-editor',
        typeVersion: 1,
        path: '/mail-templates/editor',
        title: t('mail-templates.editor.title'),
        description: t('mail-templates.editor.description'),
        nav: { group: t('mail-templates.screen.group'), icon: 'edit', order: 41 },
        api: { endpoint: settings.path },
      },
    },
  ]
}
