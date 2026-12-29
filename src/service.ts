/**
 * The mail-templates service: the registry of editable templates, the team's versions, publish
 * and rollback, resolution for sending, preview and test mails (RFC-0036 §3, §6).
 *
 * App code is trusted like the ORM: the service checks input but **not policies**; the HTTP API
 * checks the app's `MailTemplate` policy before calling it and passes a visibility check where a
 * list spans templates. Every query runs in the caller's tenant scope through the ORM (row-level
 * security on PostgreSQL, composite foreign keys on every engine).
 *
 * Failure scenarios, named:
 * - **Two editors save at once:** each save names the version it started from (`baseVersion`);
 *   a stale one is `409 mail_templates_conflict`. Two saves that both start from the latest
 *   version race on the unique `(template_id, version)` index: the loser is a 409 too, and its
 *   transaction leaves nothing behind.
 * - **The first save of a template by two editors at once:** the unique `(key, locale)` index
 *   decides; the loser re-reads the winner's row in its own savepoint.
 * - **A stored version no longer fits the code** (a variable was removed in a later release):
 *   sending falls back to the next source (the code default), with a warning naming the template
 *   and version; preview and publish answer every issue.
 * - **The database is down or the tables are missing while sending:** the code default is sent,
 *   with a warning. A transactional mail never fails because its custom wording can't be read.
 * - **No team while sending** (a system mail in a tenancy app): the code default, silently.
 *
 * @module
 */
import type { Logger } from '@strutvane/framework/contracts'
import { currentTenant } from '@strutvane/framework/database'
import { CompileCache } from './compile-cache.ts'
import {
  type CompiledTemplate,
  compileParts,
  type RenderedMail,
  renderCompiled,
  SubjectError,
} from './compose.ts'
import type { MailTemplateDefinition } from './definition.ts'
import {
  invalid,
  issue,
  isTenantRequired,
  isUniqueViolation,
  MailTemplatesError,
} from './errors.ts'
import type { PreviewInput, SaveInput } from './input.ts'
import { localeChain, ROW_ID } from './names.ts'
import { type MutableRow, type RowModel, rowModel, TEMPLATES_TABLE, VERSIONS_TABLE } from './orm.ts'
import { MailTemplateRegistry } from './registry.ts'
import { editableLocale, type MailTemplatesSettings } from './settings.ts'
import { RenderError } from './template/render.ts'
import {
  type CheckedData,
  checkData,
  sampleData,
  sampleProblem,
  type Variables,
} from './variables.ts'

/** Page sizes of the version and history lists. */
export const DEFAULT_PAGE_SIZE = 25
export const MAX_PAGE_SIZE = 100

/**
 * The most version rows one history page scans (visibility filtering can skip rows). A viewer who
 * may see only some templates can get a short page, or an end of the list, after this many hidden
 * rows in a row; the next-page cursor is always the id of a row they can see.
 */
export const MAX_SCAN = 2_000

/** The most override rows one list reads. */
export const MAX_TEMPLATE_ROWS = 5_000

/**
 * The state of one locale of a template for the current team.
 *
 * @example
 * const state: LocaleState = { locale: 'en', hasDefault: true, publishedVersion: 3, latestVersion: 4 }
 */
export interface LocaleState {
  readonly locale: string
  /** The code has a default in this locale. */
  readonly hasDefault: boolean
  /** The version the team sends; `null` sends the code default. */
  readonly publishedVersion: number | null
  /** The newest saved version (0: none saved). */
  readonly latestVersion: number
}

/**
 * A template in the list.
 *
 * @example
 * const summary: TemplateSummary = { key: 'account.welcome', description: '', locales: [] }
 */
export interface TemplateSummary {
  readonly key: string
  readonly description: string
  readonly locales: readonly LocaleState[]
}

/** A declared variable, as the editor shows it. */
export interface VariableView {
  readonly name: string
  readonly kind: string
  readonly description: string
  readonly sample: unknown
  readonly fields?: readonly VariableView[]
}

/**
 * One template in full: its variables, code defaults and the team's state per locale.
 *
 * @example
 * (await service.show('account.welcome')).variables.map((variable) => variable.name)
 */
export interface TemplateDetail extends TemplateSummary {
  readonly variables: readonly VariableView[]
  readonly defaults: Readonly<
    Record<string, { subject: string; html: string; text: string | null }>
  >
}

/**
 * A saved version without its body (lists).
 *
 * @example
 * const meta: VersionMeta = { version: 2, subject: 'Hi', authorId: '7', createdAt: '2026-12-28T10:00:00.000Z', published: true }
 */
export interface VersionMeta {
  readonly version: number
  readonly subject: string
  readonly authorId: string | null
  readonly createdAt: string | null
  readonly published: boolean
}

/** A saved version with its body. */
export interface VersionView extends VersionMeta {
  readonly html: string
  readonly text: string | null
}

/** One row of the history (every saved version of every template of the team). */
export interface HistoryEntry extends VersionMeta {
  readonly id: number
  readonly key: string
  readonly locale: string
}

/** One history row with its body (the detail panel). */
export interface HistoryDetail extends HistoryEntry {
  readonly html: string
  readonly text: string | null
}

/**
 * A page of a keyset-paged list (`nextCursor` is opaque to callers).
 *
 * @example
 * const page: Page<VersionMeta> = { data: [], hasMore: false, nextCursor: undefined, size: 25 }
 */
export interface Page<T> {
  readonly data: readonly T[]
  readonly hasMore: boolean
  readonly nextCursor: string | undefined
  readonly size: number
}

/**
 * What a send or preview renders from.
 *
 * @example
 * const resolved: ResolvedTemplate = { template, locale: 'en', source: 'default', version: null }
 */
export interface ResolvedTemplate {
  readonly template: CompiledTemplate
  readonly locale: string
  readonly source: 'default' | 'custom'
  readonly version: number | null
}

/**
 * Options of {@link MailTemplateService.resolve}.
 *
 * @example
 * await service.resolve(welcome, 'en', { cache: false })
 */
export interface ResolveOptions {
  /** Keep the compiled version for later sends (default true; previews pass false). */
  readonly cache?: boolean
  /** Read the team's published versions (default true; false resolves to the code defaults). */
  readonly custom?: boolean
}

/** A rendered preview, and what it was rendered from. */
export interface Preview extends RenderedMail {
  readonly locale: string
  readonly source: 'default' | 'custom' | 'draft'
  readonly version: number | null
}

/** History filters (a guard decides per template what the caller may see). */
export interface HistoryQuery {
  readonly key?: string
  readonly locale?: string
  readonly published?: boolean
  readonly cursor?: string
  readonly limit?: number
  /** Only rows of templates this says `true` for (the HTTP API's policy check). */
  readonly visible?: (key: string, locale: string) => Promise<boolean>
}

/** What the service needs from the app, resolved lazily (bound after `register()`). */
export interface ServiceDeps {
  readonly logger: () => Logger
  /**
   * Does the app use tenancy (read the runtime's way, per call)? Default: no. With tenancy off, a
   * current team is refused rather than served from app-wide rows (RFC-0036 §7).
   */
  readonly tenancy?: () => boolean
}

/**
 * The service (see the module docs).
 *
 * @example
 * const service = new MailTemplateService(resolveSettings({}), { logger: () => logger })
 * service.register(welcome)
 */
export class MailTemplateService {
  readonly settings: MailTemplatesSettings
  readonly registry: MailTemplateRegistry
  readonly #deps: ServiceDeps
  readonly #cache: CompileCache
  #templatesModel: RowModel | undefined
  #versionsModel: RowModel | undefined

  constructor(settings: MailTemplatesSettings, deps: ServiceDeps) {
    this.settings = settings
    this.registry = new MailTemplateRegistry(settings.fallbackLocale)
    this.#deps = deps
    this.#cache = new CompileCache(settings)
  }

  /**
   * The model classes, made on first use (a service that never touches the database makes none).
   * Every database access passes here, so the tenancy check below guards all of them.
   */
  get #templates(): RowModel {
    this.#assertTenancyMatches()
    this.#templatesModel ??= rowModel(TEMPLATES_TABLE)
    return this.#templatesModel
  }

  get #versions(): RowModel {
    this.#assertTenancyMatches()
    this.#versionsModel ??= rowModel(VERSIONS_TABLE)
    return this.#versionsModel
  }

  /**
   * A current team while tenancy reads as off means the tables have no tenant column (or the app's
   * config and its runtime disagree): serving app-wide rows would hand one team's wording to every
   * team. Refused: requests answer 503, sends fall back to the code default with a warning.
   *
   * @throws MailTemplatesError `mail_templates_unavailable`
   */
  #assertTenancyMatches(): void {
    if (this.#deps.tenancy?.() === true || currentTenant() === undefined) return
    throw new MailTemplatesError('mail_templates_unavailable', {
      message:
        'mail-templates: a team is current but tenancy reads as off (config/tenancy.ts), so app-wide templates are not served to it.',
      hint: 'Turn tenancy on in config/tenancy.ts and reinstall with node strut install:mail-templates --tenancy before migrating, or run the code outside a team.',
    })
  }

  /**
   * List a definition as editable by teams.
   *
   * @throws MailTemplatesError `mail_templates_invalid_definition` (see {@link MailTemplateRegistry.register})
   * @example
   * service.register(welcome)
   */
  register<TVariables extends Variables>(definition: MailTemplateDefinition<TVariables>): void {
    // A definition is checked with the largest limits when it is made; here again with this
    // app's settings (list length, rendered size, `allowHttp`), so a default that can't be sent
    // fails at boot.
    const sample = sampleProblem(definition.variables, this.settings.allowHttp)
    if (sample !== undefined)
      throw new MailTemplatesError('mail_templates_invalid_definition', {
        message: `Mail template ${definition.key}: the sample of ${sample.variable} must be an https: or mailto: URL (http: only with allowHttp: true in config/mail-templates.ts).`,
      })
    for (const [locale, template] of definition.defaults) {
      const result = compileParts(definition.variables, template.parts, this.settings)
      if (!result.ok) {
        const first = result.issues[0]
        throw new MailTemplatesError('mail_templates_invalid_definition', {
          message: `Mail template ${definition.key}: the ${locale} default does not fit this app's settings: ${first === undefined ? 'invalid' : `${first.field || 'template'}: ${first.message}`}`,
        })
      }
    }
    this.registry.register(definition)
  }

  /**
   * Every registered template with the team's state per locale.
   *
   * @example
   * await service.list()
   */
  async list(): Promise<TemplateSummary[]> {
    const definitions = this.registry.all()
    if (definitions.length === 0) return []
    const rows = await this.#templates
      .query()
      .whereIn(
        'key',
        definitions.map((definition) => definition.key),
      )
      .orderBy('id', 'asc')
      .limit(MAX_TEMPLATE_ROWS)
      .get()
    return definitions.map((definition) => this.#summary(definition, rows))
  }

  /**
   * One registered template in full.
   *
   * @throws MailTemplatesError `mail_templates_not_found`
   * @example
   * await service.show('account.welcome')
   */
  async show(key: string): Promise<TemplateDetail> {
    const definition = this.#definition(key)
    const rows = await this.#templates
      .query()
      .where('key', key)
      .orderBy('id', 'asc')
      .limit(MAX_TEMPLATE_ROWS)
      .get()
    const defaults: Record<string, { subject: string; html: string; text: string | null }> = {}
    for (const [locale, compiled] of definition.defaults)
      defaults[locale] = {
        subject: compiled.parts.subject,
        html: compiled.parts.html,
        text: compiled.parts.text ?? null,
      }
    return {
      ...this.#summary(definition, rows),
      variables: variableViews(definition.variables),
      defaults,
    }
  }

  /**
   * The saved versions of a template in a locale, newest first.
   *
   * @throws MailTemplatesError `mail_templates_not_found`
   * @example
   * await service.versions('account.welcome', 'en', { limit: 25 })
   */
  async versions(
    key: string,
    locale: string,
    options: { readonly cursor?: number | undefined; readonly limit?: number | undefined } = {},
  ): Promise<Page<VersionMeta>> {
    this.#editable(key, locale)
    const size = pageSize(options.limit)
    const template = await this.#templateRow(key, locale)
    if (template === undefined) return { data: [], hasMore: false, nextCursor: undefined, size }
    // Lists never load the bodies (up to maxTemplateBytes each): one version() call does.
    let query = this.#versions
      .query()
      .selectRows(...META_COLUMNS)
      .where('template_id', template['id'])
    if (options.cursor !== undefined) query = query.where('version', '<', options.cursor)
    const rows = await query
      .orderBy('version', 'desc')
      .limit(size + 1)
      .get()
    const data = rows.slice(0, size).map((row) => metaOf(row, template))
    const last = data.at(-1)
    const hasMore = rows.length > size
    return {
      data,
      hasMore,
      nextCursor: hasMore && last !== undefined ? String(last.version) : undefined,
      size,
    }
  }

  /**
   * One saved version with its body.
   *
   * @throws MailTemplatesError `mail_templates_not_found`
   * @example
   * await service.version('account.welcome', 'en', 2)
   */
  async version(key: string, locale: string, version: number): Promise<VersionView> {
    this.#editable(key, locale)
    const { template, row } = await this.#versionRow(key, locale, version)
    return viewOf(row, template)
  }

  /**
   * Save a new version (and publish it when asked). The parts are checked against the template's
   * variables with every rule of RFC-0036 §4–5; the version number is the next one.
   *
   * @throws MailTemplatesError `mail_templates_not_found`, `mail_templates_validation_failed`,
   * `mail_templates_conflict`
   * @example
   * await service.save('account.welcome', 'en', { parts: { subject: 'Hi', html: '<p>Hi</p>' }, baseVersion: 0, publish: true }, '7')
   */
  async save(
    key: string,
    locale: string,
    input: SaveInput,
    authorId: string | null,
  ): Promise<VersionView> {
    const definition = this.#editable(key, locale)
    const compiled = compileParts(definition.variables, input.parts, this.settings)
    if (!compiled.ok) throw invalid(compiled.issues)
    const parts = compiled.template.parts
    try {
      return await this.#templates.transaction(async () => {
        const template = await this.#templateRowOrCreate(key, locale)
        const latest = numberOf(template['latest_version'])
        if (input.baseVersion !== undefined && input.baseVersion !== latest) throw conflict()
        const next = latest + 1
        const row = await this.#versions.forceCreate({
          template_id: template['id'],
          version: next,
          subject: parts.subject,
          html: parts.html,
          text: parts.text ?? null,
          author_id: authorId,
        })
        Object.assign(template, {
          latest_version: next,
          ...(input.publish ? { published_version: next } : {}),
        })
        await template.save()
        await this.#prune(template)
        return viewOf(row, template)
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict()
      throw error
    }
  }

  /**
   * Publish a saved version: the team's mails use it from now on. Publishing an older version is
   * a rollback. The version is checked against the current code first (a variable may have been
   * removed since it was saved).
   *
   * @throws MailTemplatesError `mail_templates_not_found`, `mail_templates_validation_failed`
   * @example
   * await service.publish('account.welcome', 'en', 2)
   */
  async publish(key: string, locale: string, version: number): Promise<LocaleState> {
    const definition = this.#editable(key, locale)
    return this.#templates.transaction(async () => {
      const { template, row } = await this.#versionRow(key, locale, version)
      const compiled = compileParts(definition.variables, partsOf(row), this.settings)
      if (!compiled.ok) throw invalid(compiled.issues)
      Object.assign(template, { published_version: version })
      // The UPDATE above locks the template row until commit; a save that pruned this version
      // in the meantime has committed by now, so check the row is still there.
      await template.save()
      const still = await this.#versions
        .query()
        .where('template_id', template['id'])
        .where('version', version)
        .count()
      if (still === 0) throw new MailTemplatesError('mail_templates_not_found')
      return stateOf(definition, locale, template)
    })
  }

  /**
   * Stop using the team's versions in a locale: mails use the code default again. Versions are
   * kept.
   *
   * @throws MailTemplatesError `mail_templates_not_found`
   * @example
   * await service.unpublish('account.welcome', 'en')
   */
  async unpublish(key: string, locale: string): Promise<LocaleState> {
    const definition = this.#editable(key, locale)
    return this.#templates.transaction(async () => {
      const template = await this.#templateRow(key, locale)
      if (template === undefined) return stateOf(definition, locale, undefined)
      Object.assign(template, { published_version: null })
      await template.save()
      return stateOf(definition, locale, template)
    })
  }

  /**
   * Every saved version of the team's templates, newest first (the history screen).
   *
   * @example
   * await service.history({ key: 'account.welcome', limit: 25 })
   */
  async history(query: HistoryQuery = {}): Promise<Page<HistoryEntry>> {
    const size = pageSize(query.limit)
    const filtered =
      query.key !== undefined || query.locale !== undefined || query.published === true
    let templateIds: unknown[] | undefined
    if (filtered) {
      let templates = this.#templates.query()
      if (query.key !== undefined) templates = templates.where('key', query.key)
      if (query.locale !== undefined) templates = templates.where('locale', query.locale)
      const rows = await templates.orderBy('id', 'asc').limit(MAX_TEMPLATE_ROWS).get()
      const kept =
        query.published === true
          ? rows.filter(
              (row) => row['published_version'] !== null && row['published_version'] !== undefined,
            )
          : rows
      if (kept.length === 0) return { data: [], hasMore: false, nextCursor: undefined, size }
      templateIds = kept.map((row) => row['id'])
    }
    const byId = new Map<string, MutableRow>()
    const out: HistoryEntry[] = []
    const seen = new Map<string, boolean>()
    let cursor = query.cursor === undefined ? undefined : Number(query.cursor)
    let scanned = 0
    let exhausted = false
    while (out.length <= size && scanned < MAX_SCAN) {
      const batchSize = Math.min(200, MAX_SCAN - scanned)
      let versions = this.#versions.query().selectRows('id', 'template_id', ...META_COLUMNS)
      if (templateIds !== undefined) versions = versions.whereIn('template_id', templateIds)
      if (cursor !== undefined) versions = versions.where('id', '<', cursor)
      const rows = await versions.orderBy('id', 'desc').limit(batchSize).get()
      scanned += rows.length
      const missing = [...new Set(rows.map((row) => String(row['template_id'])))].filter(
        (id) => !byId.has(id),
      )
      if (missing.length > 0) {
        for (const template of await this.#templates.query().whereIn('id', missing).get())
          byId.set(String(template['id']), template)
      }
      for (const row of rows) {
        cursor = numberOf(row['id'])
        const template = byId.get(String(row['template_id']))
        if (template === undefined) continue
        const entry = historyOf(row, template)
        if (query.published === true && !entry.published) continue
        if (query.visible !== undefined) {
          const id = `${entry.key}\u0000${entry.locale}`
          let allowed = seen.get(id)
          if (allowed === undefined) {
            allowed = await query.visible(entry.key, entry.locale)
            seen.set(id, allowed)
          }
          if (!allowed) continue
        }
        out.push(entry)
        if (out.length > size) break
      }
      if (rows.length < batchSize) {
        exhausted = true
        break
      }
    }
    const data = out.slice(0, size)
    // The cursor is always the id of a returned (visible) row, never of a row the viewer can't
    // see. When the scan stopped at MAX_SCAN with some rows found, the next page goes on from the
    // last of them; with none found, the history ends here for this viewer (see the module docs).
    const last = data.at(-1)?.id
    const hasMore = last !== undefined && (out.length > size || !exhausted)
    return {
      data,
      hasMore,
      nextCursor: hasMore ? String(last) : undefined,
      size,
    }
  }

  /**
   * One history row with its body (`undefined` when it isn't the team's, or the id isn't one).
   *
   * @example
   * await service.historyEntry('42')
   */
  async historyEntry(id: string): Promise<HistoryDetail | undefined> {
    if (!ROW_ID.test(id)) return undefined
    const row = await this.#versions.query().where('id', Number(id)).first()
    if (row === undefined) return undefined
    const template = await this.#templates.query().where('id', row['template_id']).first()
    if (template === undefined) return undefined
    return { ...historyOf(row, template), html: String(row['html']), text: textOf(row['text']) }
  }

  /**
   * What a mail of `definition` in `locale` is rendered from right now: per locale of the chain
   * (`pt-BR` → `pt` → the fallback locale), the team's published version, then the code default.
   * Never throws for a database problem (see the module docs).
   *
   * @example
   * const resolved = await service.resolve(welcome, 'de')
   */
  async resolve<TVariables extends Variables>(
    definition: MailTemplateDefinition<TVariables>,
    locale?: string,
    options: ResolveOptions = {},
  ): Promise<ResolvedTemplate> {
    const chain = localeChain(locale ?? this.settings.defaultLocale, this.settings.fallbackLocale)
    const registered = this.registry.has(definition)
    let database = registered && options.custom !== false
    for (const candidate of chain) {
      if (database && editableLocale(this.settings, definition.defaults.keys(), candidate)) {
        try {
          const custom = await this.#published(definition, candidate, options.cache ?? true)
          if (custom !== undefined) return custom
        } catch (error) {
          database = false
          if (!isTenantRequired(error))
            this.#deps
              .logger()
              .warn(
                'mail-templates: the custom template could not be read; sending the code default',
                {
                  key: definition.key,
                  locale: candidate,
                  error: error instanceof Error ? error.name : typeof error,
                },
              )
        }
      }
      const fallback = definition.defaults.get(candidate)
      if (fallback !== undefined)
        return { template: fallback, locale: candidate, source: 'default', version: null }
    }
    // A definition that isn't registered may lack the fallback locale: its first default.
    const [first] = definition.defaults
    if (first === undefined) throw new MailTemplatesError('mail_templates_invalid_definition')
    return { template: first[1], locale: first[0], source: 'default', version: null }
  }

  /**
   * Render a template with checked data.
   *
   * @throws MailTemplatesError `mail_templates_render_failed` (a value of the wrong kind, a part
   * too large, a line break in the subject), naming the variable but never its value
   * @example
   * service.render(welcome, resolved, { name: 'Ada' })
   */
  render<TVariables extends Variables>(
    definition: MailTemplateDefinition<TVariables>,
    resolved: ResolvedTemplate,
    data: unknown,
  ): RenderedMail {
    const checked = checkData(
      definition.variables,
      data,
      this.settings.maxListItems,
      this.settings.allowHttp,
    )
    if (!checked.ok)
      throw new MailTemplatesError('mail_templates_render_failed', {
        message: `Mail template ${definition.key}: ${checked.problem.variable} must be a ${checked.problem.expected}.`,
      })
    return this.#render(definition.key, resolved.template, checked.data)
  }

  /**
   * Resolve and render a mail for sending. When the team's version can't be rendered with this
   * data (a list longer than the editor's sample made it too large, say), the mail is rendered
   * from the code default instead, with a warning: a team's wording never stops a mail that the
   * code default can send.
   *
   * @throws MailTemplatesError `mail_templates_render_failed` when the data is wrong or the code
   * default can't be rendered either
   * @example
   * const mail = await service.renderMail(welcome, 'en', { name: 'Ada' })
   */
  async renderMail<TVariables extends Variables>(
    definition: MailTemplateDefinition<TVariables>,
    locale: string | undefined,
    data: unknown,
  ): Promise<RenderedMail> {
    const resolved = await this.resolve(definition, locale)
    try {
      return this.render(definition, resolved, data)
    } catch (error) {
      if (
        resolved.source !== 'custom' ||
        !(error instanceof MailTemplatesError) ||
        error.code !== 'mail_templates_render_failed' ||
        !(error.cause instanceof RenderError || error.cause instanceof SubjectError) ||
        (error.cause instanceof RenderError && error.cause.code !== 'render_too_large')
      )
        throw error
      this.#deps
        .logger()
        .warn(
          'mail-templates: the custom template could not be rendered; sending the code default',
          {
            key: definition.key,
            locale: resolved.locale,
            version: resolved.version,
            reason: error.cause instanceof SubjectError ? error.cause.reason : error.cause.code,
          },
        )
      return this.render(
        definition,
        await this.resolve(definition, locale, { custom: false }),
        data,
      )
    }
  }

  /**
   * Render a preview with the template's sample data: the current wording of a locale, a saved
   * version, or draft parts.
   *
   * @throws MailTemplatesError `mail_templates_not_found`, `mail_templates_validation_failed`
   * @example
   * await service.preview('account.welcome', 'en', { kind: 'parts', parts: { subject: 'Hi', html: '<p>Hi</p>' } })
   */
  async preview(key: string, locale: string, input: PreviewInput): Promise<Preview> {
    const definition = this.#editable(key, locale)
    const samples = sampleData(definition.variables)
    if (input.kind === 'current') {
      // Previews (and test mails) never fill the send cache: an editor can repeat them at will.
      const resolved = await this.resolve(definition, locale, { cache: false })
      return {
        ...this.#renderForEditor(resolved.template, samples),
        locale: resolved.locale,
        source: resolved.source,
        version: resolved.version,
      }
    }
    if (input.kind === 'version') {
      const { row } = await this.#versionRow(key, locale, input.version)
      const compiled = compileParts(definition.variables, partsOf(row), this.settings)
      if (!compiled.ok) throw invalid(compiled.issues)
      return {
        ...this.#renderForEditor(compiled.template, samples),
        locale,
        source: 'custom',
        version: input.version,
      }
    }
    const compiled = compileParts(definition.variables, input.parts, this.settings)
    if (!compiled.ok) throw invalid(compiled.issues)
    return {
      ...this.#renderForEditor(compiled.template, samples),
      locale,
      source: 'draft',
      version: null,
    }
  }

  /** Render for preview: limits become validation issues (the editor shows them). */
  #renderForEditor(template: CompiledTemplate, data: CheckedData): RenderedMail {
    try {
      return renderCompiled(template, data, this.settings)
    } catch (error) {
      if (error instanceof SubjectError)
        throw invalid([
          issue(
            ['subject'],
            error.reason === 'header' ? 'invalid_characters' : 'subject_too_long',
            error.reason === 'header' ? {} : { max: 255 },
            'subject',
          ),
        ])
      if (error instanceof RenderError && error.code === 'render_too_large')
        throw invalid([
          issue([], 'render_too_large', { max: this.settings.maxRenderedBytes }, 'mail'),
        ])
      throw error
    }
  }

  #render(key: string, template: CompiledTemplate, data: CheckedData): RenderedMail {
    try {
      return renderCompiled(template, data, this.settings)
    } catch (error) {
      if (error instanceof SubjectError)
        throw new MailTemplatesError('mail_templates_render_failed', {
          cause: error,
          message:
            error.reason === 'header'
              ? `Mail template ${key}: a value would put a line break or control character in the subject.`
              : `Mail template ${key}: the rendered subject is longer than 255 characters.`,
        })
      if (error instanceof RenderError)
        throw new MailTemplatesError('mail_templates_render_failed', {
          cause: error,
          message:
            error.code === 'render_too_large'
              ? `Mail template ${key}: the rendered mail is larger than maxRenderedBytes.`
              : `Mail template ${key}: ${error.variable ?? 'a variable'} can't be rendered.`,
        })
      // Anything else is a bug here, not in the data: still one error contract for callers.
      throw new MailTemplatesError('mail_templates_render_failed', {
        cause: error,
        message: `Mail template ${key}: the mail can't be rendered.`,
      })
    }
  }

  async #published<TVariables extends Variables>(
    definition: MailTemplateDefinition<TVariables>,
    locale: string,
    store: boolean,
  ): Promise<ResolvedTemplate | undefined> {
    const template = await this.#templateRow(definition.key, locale)
    const published = template?.['published_version']
    if (template === undefined || published === null || published === undefined) return undefined
    const version = numberOf(published)
    const row = await this.#versions
      .query()
      .where('template_id', template['id'])
      .where('version', version)
      .first()
    const compiled =
      row === undefined
        ? undefined
        : this.#cache.compile(definition, String(row['id']), partsOf(row), store)
    if (compiled === undefined) {
      this.#deps
        .logger()
        .warn(
          'mail-templates: the published version no longer fits the template; sending the next source',
          {
            key: definition.key,
            locale,
            version,
            hint: 'Open the template in the editor, fix the issues it lists, and publish a new version.',
          },
        )
      return undefined
    }
    return { template: compiled, locale, source: 'custom', version }
  }

  #definition(key: string): MailTemplateDefinition {
    const definition = this.registry.get(key)
    if (definition === undefined) throw new MailTemplatesError('mail_templates_not_found')
    return definition
  }

  #editable(key: string, locale: string): MailTemplateDefinition {
    const definition = this.#definition(key)
    if (!editableLocale(this.settings, definition.defaults.keys(), locale))
      throw new MailTemplatesError('mail_templates_not_found')
    return definition
  }

  #summary(definition: MailTemplateDefinition, rows: readonly MutableRow[]): TemplateSummary {
    const own = new Map<string, MutableRow>()
    for (const row of rows) if (row['key'] === definition.key) own.set(String(row['locale']), row)
    const locales = [...new Set([...definition.defaults.keys(), ...own.keys()])]
      .filter((locale) => editableLocale(this.settings, definition.defaults.keys(), locale))
      .sort()
    return {
      key: definition.key,
      description: definition.description,
      locales: locales.map((locale) => stateOf(definition, locale, own.get(locale))),
    }
  }

  #templateRow(key: string, locale: string): Promise<MutableRow | undefined> {
    return this.#templates.query().where('key', key).where('locale', locale).first()
  }

  async #templateRowOrCreate(key: string, locale: string): Promise<MutableRow> {
    const found = await this.#templateRow(key, locale)
    if (found !== undefined) return found
    try {
      // Its own savepoint: a duplicate must not abort the surrounding transaction (PostgreSQL).
      return await this.#templates.transaction(() =>
        this.#templates.forceCreate({ key, locale, published_version: null, latest_version: 0 }),
      )
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      const winner = await this.#templateRow(key, locale)
      if (winner === undefined) throw error
      return winner
    }
  }

  async #versionRow(
    key: string,
    locale: string,
    version: number,
  ): Promise<{ readonly template: MutableRow; readonly row: MutableRow }> {
    const template = await this.#templateRow(key, locale)
    const row =
      template === undefined
        ? undefined
        : await this.#versions
            .query()
            .where('template_id', template['id'])
            .where('version', version)
            .first()
    if (template === undefined || row === undefined)
      throw new MailTemplatesError('mail_templates_not_found')
    return { template, row }
  }

  /** Delete the oldest versions past `maxVersions`, never the published or the latest one. */
  async #prune(template: MutableRow): Promise<void> {
    const total = await this.#versions.query().where('template_id', template['id']).count()
    const excess = total - this.settings.maxVersions
    if (excess <= 0) return
    // Re-read: this save's UPDATE holds the row lock, so a publish that committed before it is
    // seen here, and one that comes after re-checks that its version still exists.
    const fresh = await this.#templates.query().where('id', template['id']).first()
    const published = (fresh ?? template)['published_version']
    const latest = numberOf(template['latest_version'])
    const oldest = await this.#versions
      .query()
      .where('template_id', template['id'])
      .orderBy('version', 'asc')
      .limit(excess + 2)
      .get()
    let removed = 0
    for (const row of oldest) {
      if (removed >= excess) break
      const version = numberOf(row['version'])
      if (
        version === latest ||
        (published !== null && published !== undefined && version === numberOf(published))
      )
        continue
      await row.delete()
      removed++
    }
  }
}

/** The version columns a list shows (no bodies). */
const META_COLUMNS: readonly string[] = ['version', 'subject', 'author_id', 'created_at']

function conflict(): MailTemplatesError {
  return new MailTemplatesError('mail_templates_conflict')
}

function pageSize(limit: number | undefined): number {
  return limit === undefined
    ? DEFAULT_PAGE_SIZE
    : Math.min(Math.max(1, Math.trunc(limit)), MAX_PAGE_SIZE)
}

/** A count or id from a driver (number, bigint or numeric string) as a number. */
function numberOf(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && /^-?[0-9]{1,15}$/.test(value)) return Number(value)
  return 0
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** A timestamp from a driver (Date, ISO string, epoch number) as ISO 8601. */
function timeOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (typeof value === 'number') return new Date(value).toISOString()
  if (typeof value === 'string' && value !== '') {
    const parsed = new Date(
      /[zZ]|[+-][0-9]{2}:?[0-9]{2}$/.test(value) ? value : `${value.replace(' ', 'T')}Z`,
    )
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
  }
  return null
}

function partsOf(row: MutableRow): { subject: unknown; html: unknown; text: unknown } {
  return { subject: row['subject'], html: row['html'], text: row['text'] }
}

function stateOf(
  definition: MailTemplateDefinition,
  locale: string,
  row: MutableRow | undefined,
): LocaleState {
  const published = row?.['published_version']
  return {
    locale,
    hasDefault: definition.defaults.has(locale),
    publishedVersion: published === null || published === undefined ? null : numberOf(published),
    latestVersion: row === undefined ? 0 : numberOf(row['latest_version']),
  }
}

function metaOf(row: MutableRow, template: MutableRow): VersionMeta {
  const version = numberOf(row['version'])
  const published = template['published_version']
  return {
    version,
    subject: String(row['subject']),
    authorId: textOf(row['author_id']),
    createdAt: timeOf(row['created_at']),
    published: published !== null && published !== undefined && numberOf(published) === version,
  }
}

function viewOf(row: MutableRow, template: MutableRow): VersionView {
  return { ...metaOf(row, template), html: String(row['html']), text: textOf(row['text']) }
}

function historyOf(row: MutableRow, template: MutableRow): HistoryEntry {
  return {
    id: numberOf(row['id']),
    key: String(template['key']),
    locale: String(template['locale']),
    ...metaOf(row, template),
  }
}

function variableViews(variables: Variables): VariableView[] {
  return Object.entries(variables).map(([name, spec]) => {
    if (spec.kind === 'list')
      return {
        name,
        kind: spec.kind,
        description: spec.description ?? '',
        sample: spec.sample ?? null,
        fields: Object.entries(spec.fields).map(([field, fieldSpec]) => ({
          name: field,
          kind: fieldSpec.kind,
          description: fieldSpec.description ?? '',
          sample: fieldSpec.sample,
        })),
      }
    return { name, kind: spec.kind, description: spec.description ?? '', sample: spec.sample }
  })
}
