/**
 * Shared test setup: a real booted v2 `Application` with the mail-templates provider, a real
 * database (SQLite through `node:sqlite`, or PGlite: real PostgreSQL in WebAssembly) with the
 * installer's own migration replayed through the framework's real migration sandbox and run with
 * its real migrator (so the tenant variant gets composite foreign keys and, on PostgreSQL, the
 * ADR-0007 row-level-security policies), and the framework's mail fake.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
  Application,
  type AuthUser,
  DatabaseConnectionToken,
  defineConfig,
  type MailFake,
  MailManagerToken,
  type Policy,
  PolicyRegistryToken,
  ServiceProvider,
} from '@strutvane/framework'
import {
  type Actor,
  HTTP_HOOKS,
  type HttpRequestHookPayload,
  type LogFields,
  type Logger,
  type LogLevel,
} from '@strutvane/framework/contracts'
import { type Clock, ClockToken, HooksToken, LoggerToken } from '@strutvane/framework/core'
import {
  Connection,
  pgliteDriver,
  registerSchema,
  replayInSandbox,
  runMigrations,
  runWithoutTenant,
  runWithTenant,
  sql,
  sqliteDriver,
  unsafeRaw,
} from '@strutvane/framework/database'
import { afterEach } from 'vitest'
import { defineMailTemplate, type MailTemplateDefinition } from '../../src/definition.ts'
import { MIGRATION_FILE_NAME, migrationSource } from '../../src/install/stubs.ts'
import { mailTemplates } from '../../src/mail-templates.ts'
import { MailTemplatesServiceProvider } from '../../src/provider.ts'
import type { MailTemplateService } from '../../src/service.ts'
import type { BooleanVariable, TextVariable, UrlVariable } from '../../src/variables.ts'

/** A generated 32-byte key (never a fixed test value). */
export const APP_KEY: string = `base64:${randomBytes(32).toString('base64')}`

/** Tenant ids (the framework requires UUIDs). */
export const TENANT_A = '01937e2a-0000-7000-8000-00000000000a'
export const TENANT_B = '01937e2a-0000-7000-8000-00000000000b'

/** The welcome mail's variables, spelled out (isolated declarations need explicit types). */
export type WelcomeVariables = {
  readonly name: TextVariable
  readonly startUrl: UrlVariable
  readonly trial: BooleanVariable
  readonly items: { readonly kind: 'list'; readonly fields: { readonly title: TextVariable } }
}

const WELCOME_VARIABLES: WelcomeVariables = {
  name: { kind: 'text', sample: 'Ada' },
  startUrl: { kind: 'url', sample: 'https://example.com/start' },
  trial: { kind: 'boolean', sample: true },
  items: {
    kind: 'list',
    fields: { title: { kind: 'text', sample: 'Guide' } },
  },
}

/** The welcome mail every suite uses. */
export const welcome: MailTemplateDefinition<WelcomeVariables> = defineMailTemplate({
  key: 'account.welcome',
  description: 'Sent right after sign-up',
  variables: WELCOME_VARIABLES,
  defaults: {
    en: {
      subject: 'Welcome, {{ name }}',
      html: '<p>Hi {{ name }}, <a href="{{ startUrl }}">start here</a>.</p>{{#items}}<li>{{ title }}</li>{{/items}}',
      text: 'Hi {{ name }}, start at {{ startUrl }}',
    },
    de: { subject: 'Willkommen, {{ name }}', html: '<p>Hallo {{ name }}</p>' },
  },
})

/** A second registered template. */
const RECEIPT_VARIABLES: { readonly total: TextVariable } = {
  total: { kind: 'text', sample: '€10.00' },
}

export const receipt: MailTemplateDefinition<{ readonly total: TextVariable }> = defineMailTemplate(
  {
    key: 'billing.receipt',
    variables: RECEIPT_VARIABLES,
    defaults: { en: { subject: 'Your receipt', html: '<p>Total: {{ total }}</p>' } },
  },
)

/** Valid data for {@link welcome}. */
export const WELCOME_DATA = {
  name: 'Grace',
  startUrl: 'https://example.com/go',
  trial: false,
  items: [{ title: 'One' }],
} as const

/** A logger that keeps every entry. */
export class MemoryLogger implements Logger {
  readonly entries: { level: LogLevel; message: string; fields: LogFields | undefined }[] = []
  trace(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'trace', message, fields })
  }
  debug(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'debug', message, fields })
  }
  info(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'info', message, fields })
  }
  warn(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'warn', message, fields })
  }
  error(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'error', message, fields })
  }
  fatal(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'fatal', message, fields })
  }
  child(): Logger {
    return this
  }
  isLevelEnabled(): boolean {
    return true
  }
  async flush(): Promise<void> {}
  /** Messages at one level. */
  messages(level: LogLevel): string[] {
    return this.entries.filter((e) => e.level === level).map((e) => e.message)
  }
}

/** A clock that only moves when told to. */
export class StepClock implements Clock {
  #now: number
  constructor(start: number = Date.UTC(2026, 11, 28, 10, 0, 0)) {
    this.#now = start
  }
  now(): number {
    return this.#now
  }
  advance(ms: number): void {
    this.#now += ms
  }
}

const temps: string[] = []
const cleanups: (() => Promise<void>)[] = []

/** A fresh temp folder, removed after the test. */
export function tempDir(prefix = 'mail-templates-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** An actor for `call()`; `tenantId` becomes the request's tenant (the test hook below). */
export function actor(id: string, roles: readonly string[] = [], tenantId?: string): Actor {
  return {
    id,
    type: 'user',
    roles: [...roles],
    attrs: {},
    ...(tenantId === undefined ? {} : { tenantId }),
  } as Actor
}

function has(user: AuthUser | null, role: string): boolean {
  return user !== null && (user as Actor).roles.includes(role)
}

/**
 * The test policy: readers view everything but `billing.*`; editors update; publishers publish;
 * testers send tests to `@example.com` only; admins do everything.
 */
type TemplateSubject = { readonly key: string; readonly to?: string }

/** The shape of {@link templatePolicy}. */
export interface TemplatePolicy {
  viewAny(user: AuthUser | null): boolean
  view(user: AuthUser | null, template: TemplateSubject): boolean
  update(user: AuthUser | null): boolean
  publish(user: AuthUser | null): boolean
  sendTest(user: AuthUser | null, template: TemplateSubject): boolean
}

export const templatePolicy: TemplatePolicy = {
  viewAny: (user: AuthUser | null) => has(user, 'reader') || has(user, 'admin'),
  view: (user: AuthUser | null, template: TemplateSubject) =>
    has(user, 'admin') || (has(user, 'reader') && !template.key.startsWith('billing.')),
  update: (user: AuthUser | null) => has(user, 'editor') || has(user, 'admin'),
  publish: (user: AuthUser | null) => has(user, 'publisher') || has(user, 'admin'),
  sendTest: (user: AuthUser | null, template: TemplateSubject) =>
    (has(user, 'tester') || has(user, 'admin')) && (template.to ?? '').endsWith('@example.com'),
}

type Replay = Awaited<ReturnType<typeof replayInSandbox>>
const replays = new Map<boolean, Promise<Replay>>()

/** The replayed migration for a variant (the sandbox runs once per variant per file). */
function replayFor(tenancy: boolean): Promise<Replay> {
  let found = replays.get(tenancy)
  if (found === undefined) {
    found = (async () => {
      const dir = mkdtempSync(join(tmpdir(), 'mail-templates-migrations-'))
      writeFileSync(join(dir, MIGRATION_FILE_NAME), migrationSource(tenancy))
      try {
        // 60 s instead of the default 10 s: on a loaded machine the sandbox child alone can take
        // longer than 10 s to start.
        return await replayInSandbox(dir, { timeoutMs: 60_000 })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })()
    replays.set(tenancy, found)
  }
  return found
}

/** Database engines the suites run on. */
export type EngineName = 'sqlite' | 'pglite'

/** Options for {@link mailApp}. */
export interface MailAppOptions {
  readonly engine?: EngineName
  readonly tenancy?: boolean
  /** `config/mail-templates.ts`; `null`: no config file at all. */
  readonly settings?: Readonly<Record<string, unknown>> | null
  /** Policies registered explicitly (default: `MailTemplate` above). */
  readonly policies?: Readonly<Record<string, Policy<never> | Readonly<Record<string, unknown>>>>
  /** Skip creating the tables. */
  readonly tables?: boolean
  /** Run as a non-owner role after migrating (PostgreSQL: row-level security applies). */
  readonly runtimeRole?: boolean
  /** Register the two test templates at boot (default true). */
  readonly register?: boolean
  /** Runs after the app is created, before it boots (bind fakes). */
  readonly beforeBoot?: (app: Application) => void
}

/** What {@link mailApp} returns. */
export interface MailApp {
  readonly app: Application
  readonly logger: MemoryLogger
  readonly clock: StepClock
  readonly connection: Connection
  readonly mail: MailFake
  /** Call the app's API as `actor` (anonymous by default). */
  call(
    method: string,
    path: string,
    init?: {
      readonly actor?: Actor | null
      readonly body?: unknown
      readonly raw?: string
      readonly headers?: Record<string, string>
    },
  ): Promise<Response>
  /** Call and parse JSON. */
  json(
    method: string,
    path: string,
    init?: { readonly actor?: Actor | null; readonly body?: unknown },
  ): Promise<{ status: number; body: Record<string, unknown> }>
  /** Run `work` inside the app, in `tenant` when given, with the app's service. */
  as<T>(tenant: string | undefined, work: (service: MailTemplateService) => Promise<T>): Promise<T>
  /** Run raw SQL outside any tenant (test inspection). */
  raw(statement: ReturnType<typeof sql>): Promise<Record<string, unknown>[]>
}

/** A real Application with the mail-templates provider, booted (APP_ENV=testing). */
export async function mailApp(options: MailAppOptions = {}): Promise<MailApp> {
  const tenancy = options.tenancy ?? false
  const engine = options.engine ?? 'sqlite'
  const basePath = tempDir('mail-templates-app-')
  mkdirSync(join(basePath, 'storage', 'framework'), { recursive: true })
  mkdirSync(join(basePath, 'storage', 'logs'), { recursive: true })
  const replay = await replayFor(tenancy)
  const connection =
    engine === 'sqlite'
      ? new Connection(sqliteDriver(':memory:'))
      : new Connection(pgliteDriver(await PGlite.create()))
  cleanups.push(() => connection.close())
  if (options.tables !== false) await runMigrations(connection, replay)
  if (options.runtimeRole === true && engine === 'pglite') {
    await runWithoutTenant('test setup', async () => {
      await connection.run(sql`CREATE ROLE app_runtime NOLOGIN`)
      await connection.run(sql`GRANT USAGE ON SCHEMA public TO app_runtime`)
      await connection.run(
        sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(
        sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(sql`SET ROLE app_runtime`)
    })
  }
  registerSchema({
    version: 1,
    tables:
      options.tables === false
        ? {}
        : Object.fromEntries(replay.state.tables.map((table) => [table.name, table])),
  })
  const policies = options.policies ?? { MailTemplate: templatePolicy }
  const register = options.register ?? true
  class TestProvider extends ServiceProvider {
    override boot(app: Application): void {
      // The auth package's job in a real app: the actor's tenant becomes the request's tenant.
      app.make(HooksToken).on(
        HTTP_HOOKS.request,
        (payload) => {
          const p = payload as HttpRequestHookPayload
          const tenantId = (p.actor as { tenantId?: string } | null)?.tenantId
          if (tenantId === undefined) return undefined
          return { ...p, tenant: { id: tenantId } } as HttpRequestHookPayload
        },
        { name: 'test.tenant' },
      )
      const registry = app.make(PolicyRegistryToken)
      for (const [name, policy] of Object.entries(policies))
        registry.register({ name }, policy as Policy<never>)
      if (register) {
        mailTemplates().register(welcome)
        mailTemplates().register(receipt)
      }
    }
  }
  const settings = options.settings === undefined ? {} : options.settings
  const app = Application.configure({
    basePath,
    env: { APP_ENV: 'testing', APP_KEY, APP_URL: 'http://localhost' },
  })
    .withConfig({
      app: defineConfig(() => ({
        name: 'mail-templates',
        env: 'testing',
        debug: false,
        url: 'http://localhost',
        key: APP_KEY,
      })),
      tenancy: defineConfig(() => ({ enabled: tenancy, column: 'tenant_id' })),
      mail: defineConfig(() => ({
        default: 'array',
        mailers: { array: { transport: 'array' } },
        from: { address: 'app@example.com', name: 'App' },
      })),
      ...(settings === null ? {} : { mailTemplates: defineConfig(() => settings) }),
    })
    .withProviders([MailTemplatesServiceProvider, TestProvider])
    .create()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  app.container.value(LoggerToken, logger)
  app.container.value(ClockToken, clock)
  app.container.value(DatabaseConnectionToken, connection)
  options.beforeBoot?.(app)
  await app.boot()
  cleanups.push(async () => {
    await app.shutdown()
  })
  const mail = app.make(MailManagerToken).fake()
  const call: MailApp['call'] = (method, path, init = {}) => {
    const { actor: who = null, body, raw } = init
    const text = raw ?? (body === undefined ? undefined : JSON.stringify(body))
    return app.handle(
      new Request(`http://localhost${path}`, {
        method,
        ...(text === undefined
          ? {}
          : { body: text, headers: { 'content-type': 'application/json', ...init.headers } }),
      }),
      { testing: { withoutCsrf: true, ...(who === null ? {} : { actor: who }) } },
    )
  }
  return {
    app,
    logger,
    clock,
    connection,
    mail,
    call,
    async json(method, path, init) {
      const response = await call(method, path, init)
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
      }
    },
    as(tenant, work) {
      return app.run(() =>
        tenant === undefined
          ? work(mailTemplates())
          : runWithTenant(tenant, () => work(mailTemplates())),
      )
    },
    async raw(statement) {
      const result = await runWithoutTenant('test inspection', () =>
        connection.run(unsafeRaw('test inspection', statement)),
      )
      return result.rows.map((row) => ({ ...row }))
    },
  }
}
