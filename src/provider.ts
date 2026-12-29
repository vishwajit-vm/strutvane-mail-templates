/**
 * `@strutvane/mail-templates/provider`: wires mail templates into an app. The installer lists
 * {@link MailTemplatesServiceProvider} in `bootstrap/providers.ts`.
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **Container tokens:** its own `MailTemplateServiceToken` (what `mailTemplates()` returns);
 *   `PolicyRegistryToken`, `MailManagerToken`, `RateLimitStoreToken`, `KeyringToken`,
 *   `MessagesToken`, `LoggerToken`, `ClockToken` and `ScreenRegistryToken` from the framework.
 * - **Hooks:** `errors.register` (its problem codes, through `ErrorRegistryToken`).
 * - **HTTP + manifest:** the JSON API under `path` in the `api` group, and the history screen
 *   for `@strutvane/ui` with its `mail-templates.*` labels (`app.addMessages`).
 *
 * Failure scenarios:
 * - **Invalid `config/mail-templates.ts`:** the boot fails naming the setting.
 * - **The tables missing from the schema** (the migration not run): one warning at boot naming
 *   the command; requests answer `503 mail_templates_unavailable`; mails send the code default.
 * - **A framework without the screen registry:** a debug line; the API works without screens.
 * - **`allowHttp: true` outside `APP_ENV=local`:** one warning at boot (RFC-0036 Q6).
 * - **A per-process rate-limit store** (the memory cache): one warning at boot; each process then
 *   counts test mails on its own.
 * - **No app keyring** (no `APP_KEY`, outside `testing`): the boot fails naming the fix, because
 *   test-mail counters are keyed by an HMAC derived from the app key.
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import {
  type Application,
  type CacheStore,
  KeyringToken,
  MailManagerToken,
  MemoryCacheStore,
  PolicyRegistryToken,
  RateLimitStoreToken,
  ServiceProvider,
} from '@strutvane/framework'
import type { Container } from '@strutvane/framework/core'
import {
  ClockToken,
  ErrorRegistryToken,
  LoggerToken,
  MessagesToken,
  ScreenRegistryToken,
  systemClock,
} from '@strutvane/framework/core'
import { MailTemplatesError, registerMailTemplatesErrors } from './errors.ts'
import { createHandlers, type MailTemplatesHandlers } from './http/handlers.ts'
import { createTranslator, MAIL_TEMPLATES_MESSAGES_EN } from './messages.ts'
import { rowModel, TEMPLATES_TABLE, VERSIONS_TABLE } from './orm.ts'
import { RATE_KEY_PURPOSE } from './rate-limit.ts'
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
      tenancy: () => tenancyOn(app),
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
        rateStore: () => rateStore(app.container),
        rateSecret: rateSecret(app),
        translate: createTranslator(() =>
          app.container.has(MessagesToken) ? app.make(MessagesToken) : undefined,
        ),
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
    if (app.container.has(ErrorRegistryToken))
      registerMailTemplatesErrors(app.make(ErrorRegistryToken))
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
    // Fails the boot without a keyring (outside testing), instead of at the first test mail.
    rateSecret(app)
    if (rateStore(container) instanceof MemoryCacheStore)
      logger.warn('mail-templates: test-mail limits are counted per process', {
        hint: 'The rate-limit store is the memory cache, so each process allows testMailsPerMinute on its own. Use a shared cache store (database, redis) in config/cache.ts for one limit across processes.',
      })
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

/** One fallback store per container when the app bound none (a bare kernel, tests). */
const fallbackStores = new WeakMap<Container, CacheStore>()

/** The app's rate-limit store, or an in-memory one when none is bound. */
function rateStore(container: Container): CacheStore {
  if (container.has(RateLimitStoreToken)) return container.make(RateLimitStoreToken)
  let store = fallbackStores.get(container)
  if (store === undefined) {
    store = new MemoryCacheStore({
      clock: container.has(ClockToken) ? container.make(ClockToken) : systemClock,
    })
    fallbackStores.set(container, store)
  }
  return store
}

/** One random key per app when it has no keyring in `testing` (counts stay within the process). */
const testingSecrets = new WeakMap<Application, Uint8Array>()

/**
 * The HMAC key of the test-mail counters: the keyring's subkey for `mail-templates.rate-limit`
 * (the current key: a rotation starts the windows again). Without a keyring the boot fails, except
 * in `testing`, where a random key per app is enough.
 */
function rateSecret(app: Application): Uint8Array {
  if (app.container.has(KeyringToken)) return app.make(KeyringToken).derive(RATE_KEY_PURPOSE)
  if (app.environment === 'testing') {
    let secret = testingSecrets.get(app)
    if (secret === undefined) {
      secret = randomBytes(32)
      testingSecrets.set(app, secret)
    }
    return secret
  }
  throw new MailTemplatesError('mail_templates_invalid_config', {
    message:
      'mail-templates: no app keyring is bound, so test-mail counters cannot be keyed. Set APP_KEY (node strut key:generate).',
  })
}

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
