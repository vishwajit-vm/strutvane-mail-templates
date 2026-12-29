/**
 * `@strutvane/mail-templates/provider`: wires mail templates into an app. The installer lists
 * {@link MailTemplatesServiceProvider} in `bootstrap/providers.ts`.
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **Container tokens:** its own `MailTemplateServiceToken` (what `mailTemplates()` returns);
 *   `PolicyRegistryToken`, `MailManagerToken`, `LoggerToken`, `ClockToken` and
 *   `ScreenRegistryToken` from the framework.
 * - **HTTP + manifest:** the JSON API under `path` in the `api` group, and the history screen
 *   for `@strutvane/ui` with its `mail-templates.*` labels (`app.addMessages`).
 *
 * Failure scenarios:
 * - **Invalid `config/mail-templates.ts`:** the boot fails naming the setting.
 * - **The tables missing from the schema** (the migration not run): one warning at boot naming
 *   the command; requests answer `503 mail_templates_unavailable`; mails send the code default.
 * - **A framework without the screen registry:** a debug line; the API works without screens.
 * - **`allowHttp: true` outside `APP_ENV=local`:** one warning at boot (RFC-0036 Q6).
 *
 * @module
 */
import {
  type Application,
  MailManagerToken,
  PolicyRegistryToken,
  ServiceProvider,
} from '@strutvane/framework'
import { ClockToken, LoggerToken, ScreenRegistryToken } from '@strutvane/framework/core'
import { createHandlers, type MailTemplatesHandlers } from './http/handlers.ts'
import { MAIL_TEMPLATES_MESSAGES_EN } from './messages.ts'
import { rowModel, TEMPLATES_TABLE, VERSIONS_TABLE } from './orm.ts'
import { MAIL_TEMPLATES_PACKAGE, screenRegistrations } from './screens.ts'
import { MailTemplateService } from './service.ts'
import { CONFIG_KEY, type MailTemplatesSettings, resolveSettings } from './settings.ts'
import { MailTemplateServiceToken } from './tokens.ts'

export { MAIL_TEMPLATE_TARGET } from './policy.ts'
export { MailTemplateServiceToken } from './tokens.ts'

/**
 * The service provider (see the module docs).
 *
 * @example
 * // bootstrap/providers.ts
 * const providers: readonly AnyProvider[] = [AppServiceProvider, MailTemplatesServiceProvider]
 */
export class MailTemplatesServiceProvider extends ServiceProvider {
  #settings: MailTemplatesSettings | undefined

  /** The resolved settings (after `register()`). */
  get settings(): MailTemplatesSettings | undefined {
    return this.#settings
  }

  override register(app: Application): void {
    const repository = app.configRepository
    const settings = resolveSettings(
      repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined,
    )
    this.#settings = settings
    const service = new MailTemplateService(settings, {
      logger: () => app.make(LoggerToken).child({ module: 'mail-templates' }),
    })
    app.container.value(MailTemplateServiceToken, service)
    app.addMessages(MAIL_TEMPLATES_MESSAGES_EN)
    if (!settings.routes) return
    // Resolved on first use: the logger, policies and mail are bound by the time a request arrives.
    let handlers: MailTemplatesHandlers | undefined
    const ready = (): MailTemplatesHandlers => {
      handlers ??= createHandlers({
        service,
        policies: () => app.make(PolicyRegistryToken),
        mail: () => app.make(MailManagerToken),
        logger: app.make(LoggerToken).child({ module: 'mail-templates' }),
        tenancy: tenancyOn(app),
        now: () => app.make(ClockToken).now(),
      })
      return handlers
    }
    app.addRoutes(
      (router) => {
        router.get('/', (ctx) => ready().list(ctx)).name('mail-templates.index')
        router.get('/history', (ctx) => ready().history(ctx)).name('mail-templates.history')
        router
          .get('/history/{id}', (ctx) => ready().historyEntry(ctx))
          .name('mail-templates.history.show')
        router.get('/{key}', (ctx) => ready().show(ctx)).name('mail-templates.show')
        router
          .get('/{key}/{locale}/versions', (ctx) => ready().versions(ctx))
          .name('mail-templates.versions')
        router
          .post('/{key}/{locale}/versions', (ctx) => ready().save(ctx))
          .name('mail-templates.versions.store')
        router
          .get('/{key}/{locale}/versions/{version}', (ctx) => ready().version(ctx))
          .name('mail-templates.versions.show')
        router
          .post('/{key}/{locale}/publish', (ctx) => ready().publish(ctx))
          .name('mail-templates.publish')
        router
          .post('/{key}/{locale}/unpublish', (ctx) => ready().unpublish(ctx))
          .name('mail-templates.unpublish')
        router
          .post('/{key}/{locale}/preview', (ctx) => ready().preview(ctx))
          .name('mail-templates.preview')
        router.post('/{key}/{locale}/test', (ctx) => ready().test(ctx)).name('mail-templates.test')
      },
      { prefix: settings.path, group: 'api' },
    )
  }

  override boot(app: Application): void {
    const settings = this.#settings ?? resolveSettings(undefined)
    const logger = app.make(LoggerToken).child({ module: 'mail-templates' })
    for (const table of [TEMPLATES_TABLE, VERSIONS_TABLE]) {
      try {
        rowModel(table).info()
      } catch {
        logger.warn('mail-templates: a table is not in the schema', {
          table,
          hint: 'Run node strut migrate (node strut install:mail-templates writes its migration).',
        })
      }
    }
    if (settings.allowHttp && app.environment !== 'local')
      logger.warn('mail-templates: allowHttp is on outside local', {
        hint: 'Teams can put plain http: links and images in mails, which can be rewritten on the way. Set allowHttp: false in config/mail-templates.ts unless every link must stay http:.',
      })
    const container = app.container
    if (!settings.routes) return
    if (!container.has(ScreenRegistryToken)) {
      logger.debug(
        'mail-templates: no screen registry (framework older than 0.5); no admin screens',
      )
      return
    }
    const registrar = container.make(ScreenRegistryToken).for(MAIL_TEMPLATES_PACKAGE)
    const policies = () => app.make(PolicyRegistryToken)
    for (const registration of screenRegistrations(settings, policies, tenancyOn(app)))
      registrar.add(registration)
  }
}

export default MailTemplatesServiceProvider

/** Does the app use tenancy (`config/tenancy.ts` saying `enabled: true`)? */
function tenancyOn(app: Application): boolean {
  const repository = app.configRepository
  const tenancy: unknown = repository.has('tenancy') ? repository.get('tenancy') : undefined
  return (
    typeof tenancy === 'object' &&
    tenancy !== null &&
    (tenancy as { readonly enabled?: unknown }).enabled === true
  )
}
