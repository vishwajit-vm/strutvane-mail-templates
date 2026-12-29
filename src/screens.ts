/**
 * The admin screen (RFC-0016, RFC-0036 §8), registered with the framework's screen registry for
 * `@strutvane/ui` to draw. The package ships no UI code.
 *
 * - **`mail-templates.history`** (`table-timeline` v1): every saved version of the team's
 *   templates, newest first, with filters (template, language), a "Published" tab and a detail
 *   panel showing the subject, the text part and the HTML part **as code** (never rendered as
 *   HTML in the admin). It needs the permission `permissions.view` (`mail_templates.view` by
 *   default) **and** a `visible` check that the `MailTemplate` policy allows `viewAny`. In a
 *   tenancy app it is a tenant screen (the API refuses requests without a team); its path is
 *   `uiPath` (default `/mail-templates`).
 *
 * **No editor screen in 0.1** (RFC-0036 §8, decided at acceptance): an editor writes (save,
 * publish, test send), and RFC-0016 keeps screen types other than the resource board and calendar
 * read-only. Editing goes through the JSON API. The preview contract stays exported:
 * {@link PREVIEW_SANDBOX} says how an app's own page (or a later UI) must show a rendered preview.
 *
 * The permission and the policy decide who sees the screen in the sidebar; every API call still
 * checks the `MailTemplate` policy itself.
 *
 * @module
 */
import type { PolicyRegistry } from '@strutvane/framework'
import type {
  ScreenRegistration,
  ScreenText,
  ScreenVisibilityContext,
  TableTimelineScreen,
} from '@strutvane/framework/contracts'
import { mayTemplate } from './policy.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './service.ts'
import type { MailTemplatesSettings } from './settings.ts'

/** The package name screens are registered for (it owns the id prefix `mail-templates`). */
export const MAIL_TEMPLATES_PACKAGE = '@strutvane/mail-templates'

/** The screen id. */
export const HISTORY_SCREEN_ID = 'mail-templates.history'

/**
 * How a page must show a rendered preview (`POST …/preview`): an app's own editor page, or a
 * later UI once an editor screen type exists (RFC-0036 §8, gap 4).
 *
 * **Why a hard requirement?** A preview is HTML a team wrote: sanitised, but still able to style
 * itself (`display`, `opacity`, layout) and to look like anything. Inside the admin's own page it
 * could pose as admin controls. In an `<iframe sandbox="">` with `srcdoc` it gets an opaque
 * origin, no scripts, no forms, no navigation of the admin; the CSP blocks every load except
 * images over https and inline styles. A UI that can't do this must show the HTML as code.
 *
 * **Why exported from the package entry?** It is the one definition of the contract (RFC-0036 §8,
 * §17 item 2): a UI imports it instead of copying the values, so a later tightening of the CSP
 * reaches every UI with the package upgrade. It is frozen, so no caller can loosen it for others.
 *
 * @example
 * import { PREVIEW_SANDBOX } from '@strutvane/mail-templates'
 *
 * // `preview` is the `data` of `POST /api/_mail-templates/{key}/{locale}/preview`.
 * const frame = document.createElement(PREVIEW_SANDBOX.frame)
 * frame.setAttribute('sandbox', PREVIEW_SANDBOX.sandbox)
 * frame.setAttribute('csp', PREVIEW_SANDBOX.csp)
 * frame.srcdoc = preview.html
 */
export const PREVIEW_SANDBOX: {
  readonly frame: 'iframe'
  readonly sandbox: ''
  readonly csp: string
  readonly required: true
} = Object.freeze({
  frame: 'iframe',
  sandbox: '',
  csp: "default-src 'none'; img-src https: cid:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
  required: true,
})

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
  settings: Pick<MailTemplatesSettings, 'path' | 'uiPath'>,
): TableTimelineScreen<ScreenText> {
  const endpoint = `${settings.path}/history`
  return {
    id: HISTORY_SCREEN_ID,
    type: 'table-timeline',
    typeVersion: 1,
    path: settings.uiPath,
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
 * The screen registrations: the history screen, shown to actors with `permissions.view` whom the
 * `MailTemplate` policy also lets `viewAny`; a tenant screen in a tenancy app, else `any`.
 *
 * @example
 * for (const registration of screenRegistrations(settings, () => policies, tenancy)) registrar.add(registration)
 */
export function screenRegistrations(
  settings: Pick<MailTemplatesSettings, 'path' | 'uiPath' | 'viewPermission'>,
  policies: () => PolicyRegistry,
  tenancy: boolean,
): ScreenRegistration[] {
  const visible = async (context: ScreenVisibilityContext): Promise<boolean> => {
    let registry: PolicyRegistry
    try {
      registry = policies()
    } catch {
      return false
    }
    return mayTemplate(registry, 'viewAny', context.actor)
  }
  return [
    {
      audience: tenancy ? 'tenant' : 'any',
      permission: settings.viewPermission,
      visible,
      screen: historyScreen(settings),
    },
  ]
}
