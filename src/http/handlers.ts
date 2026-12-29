/**
 * The JSON API (RFC-0036 §6), mounted under `path` (default `/api/_mail-templates`) in the app's
 * `api` group (CSRF on unsafe methods, the framework's rate limiting):
 *
 * | Route | Needs (on `MailTemplate`) |
 * |---|---|
 * | `GET /` | `viewAny`; each listed template also passes `view` |
 * | `GET /history`, `GET /history/{id}` | `viewAny`; each row's template passes `view` |
 * | `GET /{key}` | `view` (else the same 404 as an unknown key) |
 * | `GET /{key}/{locale}/versions`, `…/versions/{version}` | `view` |
 * | `POST /{key}/{locale}/versions` | `view` (404), `update` (403); with `publish: true` also `publish` |
 * | `POST /{key}/{locale}/publish`, `…/unpublish` | `view` (404), `publish` (403) |
 * | `POST /{key}/{locale}/preview` | `view` |
 * | `POST /{key}/{locale}/test` | `view` (404), `sendTest` (403, it sees the recipient), the test-mail limit (429) |
 *
 * **Deny by default, without enumeration:** an unknown key, a malformed key or locale, a locale
 * the app doesn't allow, a missing version and a template the caller may not view all answer the
 * same `404 mail_templates_not_found`.
 *
 * **Tenancy:** every query runs in the request's tenant scope (the app sets it); a request
 * without a tenant in a tenancy app is `403 mail_templates_tenant_required`, before anything else.
 *
 * Errors the framework raises for the request itself (415, 413, malformed JSON) are left to the
 * framework's own problem rendering; anything unexpected is logged by name only (a database error
 * message can quote data) and answered `503 mail_templates_unavailable`.
 *
 * @module
 */
import type { AuthUser, HttpContext, MailManager, PolicyRegistry } from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import { currentTenant } from '@strutvane/framework/database'
import { isMailTemplatesError, isTenantRequired, MailTemplatesError } from '../errors.ts'
import { checkEmpty, checkPreview, checkPublish, checkSave, checkTest } from '../input.ts'
import { MailTemplateTestMail } from '../mailable.ts'
import { isLocale, isTemplateKey, VERSION_NUMBER } from '../names.ts'
import { type MailTemplateAbility, mayTemplate } from '../policy.ts'
import { TestMailLimiter } from '../rate-limit.ts'
import type { MailTemplateService, Page } from '../service.ts'
import { parseHistoryQuery, parseNoQuery, parseVersionsQuery } from './query.ts'
import { json, problem, problemFrom } from './respond.ts'

/**
 * What the handlers need.
 *
 * @example
 * createHandlers({ service, policies: () => app.make(PolicyRegistryToken), mail: () => app.make(MailManagerToken), logger, tenancy: false, now: () => clock.now() })
 */
export interface HandlerOptions {
  readonly service: MailTemplateService
  /** The app's policy registry, resolved per request. */
  readonly policies: () => PolicyRegistry
  /** The app's mail manager (test mails). */
  readonly mail: () => MailManager
  readonly logger: Logger
  /** The app uses tenancy (`config/tenancy.ts`): every route then needs a current tenant. */
  readonly tenancy: boolean
  /** The time, from the app's clock (the test-mail limit). */
  readonly now: () => number
}

/**
 * The route handlers.
 *
 * @example
 * router.get('/', (ctx) => handlers.list(ctx))
 */
export interface MailTemplatesHandlers {
  list(ctx: HttpContext): Promise<Response>
  show(ctx: HttpContext): Promise<Response>
  versions(ctx: HttpContext): Promise<Response>
  save(ctx: HttpContext): Promise<Response>
  version(ctx: HttpContext): Promise<Response>
  publish(ctx: HttpContext): Promise<Response>
  unpublish(ctx: HttpContext): Promise<Response>
  preview(ctx: HttpContext): Promise<Response>
  test(ctx: HttpContext): Promise<Response>
  history(ctx: HttpContext): Promise<Response>
  historyEntry(ctx: HttpContext): Promise<Response>
}

/** The largest author id kept (longer ids are stored as `null`). */
const AUTHOR_ID = /^[A-Za-z0-9_.:@-]{1,64}$/

/**
 * Build the handlers (see the module docs).
 *
 * @example
 * const handlers = createHandlers(options)
 */
export function createHandlers(options: HandlerOptions): MailTemplatesHandlers {
  const { service } = options
  const limiter = new TestMailLimiter(service.settings.testMailsPerMinute, options.now)

  const serve = async (
    ctx: HttpContext,
    work: (user: AuthUser, registry: PolicyRegistry) => Promise<Response>,
  ): Promise<Response> => {
    try {
      if (ctx.user === null) return problem('mail_templates_unauthenticated')
      if (options.tenancy && currentTenant() === undefined)
        return problem('mail_templates_tenant_required')
      return await work(ctx.user, options.policies())
    } catch (error) {
      if (isMailTemplatesError(error)) return problemFrom(error)
      if (isTenantRequired(error)) return problem('mail_templates_tenant_required')
      if (isRequestError(error)) throw error
      options.logger.warn('mail-templates: a request failed', {
        error: error instanceof Error ? error.name : typeof error,
        code: errorCode(error),
      })
      return problem('mail_templates_unavailable')
    }
  }

  /** The key in the URL, if registered and the caller may view it; else the same 404. */
  const visibleKey = async (
    ctx: HttpContext,
    registry: PolicyRegistry,
    user: AuthUser,
  ): Promise<string> => {
    const key = ctx.param('key')
    if (!isTemplateKey(key) || service.registry.get(key) === undefined) throw notFound()
    if (!(await mayTemplate(registry, 'view', user, { key }))) throw notFound()
    return key
  }

  /** The key and locale in the URL, if viewable; then `ability` (403) when given. */
  const target = async (
    ctx: HttpContext,
    registry: PolicyRegistry,
    user: AuthUser,
    ability?: MailTemplateAbility,
  ): Promise<{ readonly key: string; readonly locale: string }> => {
    const key = ctx.param('key')
    const locale = ctx.param('locale')
    if (!isTemplateKey(key) || service.registry.get(key) === undefined || !isLocale(locale))
      throw notFound()
    if (!(await mayTemplate(registry, 'view', user, { key, locale }))) throw notFound()
    if (ability !== undefined && !(await mayTemplate(registry, ability, user, { key, locale })))
      throw forbidden()
    return { key, locale }
  }

  /**
   * One info line per change (RFC-0036 §7, ADR-0022): key, locale, version and actor id, never a
   * subject, body, value or recipient.
   */
  const audit = (
    message: string,
    key: string,
    locale: string,
    version: number | null,
    actor: string | null,
    extra: Readonly<Record<string, boolean>> = {},
  ): void => {
    options.logger.info(message, { key, locale, version, actor, ...extra })
  }

  const versionParam = (ctx: HttpContext): number => {
    const value = ctx.param('version')
    if (!VERSION_NUMBER.test(value)) throw notFound()
    return Number(value)
  }

  return {
    list: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        if (!(await mayTemplate(registry, 'viewAny', user)))
          return problem('mail_templates_forbidden')
        const all = await service.list()
        const data = []
        for (const summary of all)
          if (await mayTemplate(registry, 'view', user, { key: summary.key })) data.push(summary)
        return json(200, { data })
      }),
    show: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        return json(200, { data: await service.show(await visibleKey(ctx, registry, user)) })
      }),
    versions: (ctx) =>
      serve(ctx, async (user, registry) => {
        const query = parseVersionsQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user)
        return json(200, listResult(await service.versions(key, locale, query)))
      }),
    save: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user, 'update')
        const input = checkSave(await ctx.body())
        if (input.publish && !(await mayTemplate(registry, 'publish', user, { key, locale })))
          return problem('mail_templates_forbidden')
        const actor = actorId(user)
        const saved = await service.save(key, locale, input, actor)
        audit('mail-templates: version saved', key, locale, saved.version, actor, {
          published: saved.published,
        })
        return json(201, { data: saved })
      }),
    version: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user)
        return json(200, { data: await service.version(key, locale, versionParam(ctx)) })
      }),
    publish: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user, 'publish')
        const version = checkPublish(await ctx.body())
        const state = await service.publish(key, locale, version)
        audit('mail-templates: version published', key, locale, version, actorId(user))
        return json(200, { data: state })
      }),
    unpublish: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user, 'publish')
        checkEmpty(await optionalBody(ctx))
        const state = await service.unpublish(key, locale)
        audit('mail-templates: version unpublished', key, locale, null, actorId(user))
        return json(200, { data: state })
      }),
    preview: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user)
        const input = checkPreview(await optionalBody(ctx))
        // Draft parts are editing (rendering any text an editor types); viewing covers only the
        // saved wording.
        if (
          input.kind === 'parts' &&
          !(await mayTemplate(registry, 'update', user, { key, locale }))
        )
          return problem('mail_templates_forbidden')
        return json(200, { data: await service.preview(key, locale, input) })
      }),
    test: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const { key, locale } = await target(ctx, registry, user)
        const input = checkTest(await ctx.body())
        if (!(await mayTemplate(registry, 'sendTest', user, { key, locale, to: input.to })))
          return problem('mail_templates_forbidden')
        if (
          !limiter.takeAll([
            `user\u0000${currentTenant() ?? ''}\u0000${String(user.id)}`,
            `to\u0000${recipientKey(input.to)}`,
          ])
        )
          return problem('mail_templates_rate_limited')
        const preview = await service.preview(
          key,
          locale,
          input.version === undefined
            ? { kind: 'current' }
            : { kind: 'version', version: input.version },
        )
        const mailer = options.mail().mailer(service.settings.testMailer ?? undefined)
        await mailer.to(input.to).send(new MailTemplateTestMail(key, preview))
        audit('mail-templates: test mail sent', key, locale, preview.version, actorId(user))
        return json(202, {
          data: { to: input.to, subject: `[Test] ${preview.subject}`, version: preview.version },
        })
      }),
    history: (ctx) =>
      serve(ctx, async (user, registry) => {
        const query = parseHistoryQuery(ctx.query)
        if (!(await mayTemplate(registry, 'viewAny', user)))
          return problem('mail_templates_forbidden')
        const page = await service.history({
          ...(query.key === undefined ? {} : { key: query.key }),
          ...(query.locale === undefined ? {} : { locale: query.locale }),
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
          published: query.published,
          limit: query.limit,
          visible: (key, locale) => mayTemplate(registry, 'view', user, { key, locale }),
        })
        return json(200, listResult(page))
      }),
    historyEntry: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        if (!(await mayTemplate(registry, 'viewAny', user)))
          return problem('mail_templates_forbidden')
        const entry = await service.historyEntry(ctx.param('id'))
        if (
          entry === undefined ||
          !(await mayTemplate(registry, 'view', user, { key: entry.key, locale: entry.locale }))
        )
          return problem('mail_templates_not_found')
        return json(200, { data: entry })
      }),
  }
}

/** A page as the framework's `ListResult` (what `@strutvane/ui`'s table-timeline reads). */
function listResult<T>(page: Page<T>): unknown {
  return {
    data: page.data,
    meta: {
      page: {
        size: page.size,
        hasMore: page.hasMore,
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
      },
    },
  }
}

/** A body that may be absent (`POST …/preview` with no body renders the current wording). */
async function optionalBody(ctx: HttpContext): Promise<unknown> {
  const length = ctx.request.headers.get('content-length')
  if (length === '0' || (length === null && ctx.request.headers.get('content-type') === null))
    return undefined
  return ctx.body()
}

/** The user's id as stored and logged: `null` when it doesn't fit {@link AUTHOR_ID}. */
function actorId(user: AuthUser): string | null {
  const id = String(user.id)
  return AUTHOR_ID.test(id) ? id : null
}

function notFound(): MailTemplatesError {
  return new MailTemplatesError('mail_templates_not_found')
}

function forbidden(): MailTemplatesError {
  return new MailTemplatesError('mail_templates_forbidden')
}

/** A 4xx the framework raised about the request itself (415, 413, malformed JSON). */
function isRequestError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const status = (error as { readonly status?: unknown }).status
  return typeof status === 'number' && status >= 400 && status < 500
}

function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as { readonly code?: unknown }).code : undefined
  return typeof code === 'string' && /^[a-z0-9_]{1,64}$/i.test(code) ? code : undefined
}

/**
 * The per-recipient limiter key of an address: the local part lower-cased and without a
 * `+suffix`, so `Ada@x`, `ADA@x` and `ada+1@x` (one mailbox at most providers) share one budget.
 * Only the key: the mail goes to the address as typed.
 *
 * @example
 * recipientKey('Ada+test@example.com') // 'ada@example.com'
 */
export function recipientKey(address: string): string {
  const at = address.lastIndexOf('@')
  const local = address.slice(0, at).toLowerCase()
  const plus = local.indexOf('+')
  return `${plus > 0 ? local.slice(0, plus) : local}${address.slice(at)}`
}
