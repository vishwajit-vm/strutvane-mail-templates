/**
 * The files the mail-templates package writes into an app: `config/mail-templates.ts`, the
 * `MailTemplate` policy and the migration of its two tables. The app owns them afterwards (the
 * Laravel way).
 *
 * The migration's file name carries a fixed timestamp, so installing twice (or in any order with
 * other packages) never creates a second copy: the installer only writes it when it is missing.
 *
 * @module
 */

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/mail-templates.ts'

/** Where the installer writes the policy. */
export const POLICY_PATH = 'app/policies/mail-template.policy.ts'

/** The migration's file name (without folder). */
export const MIGRATION_FILE_NAME = '2026_12_28_000000_create_mail_templates_tables.ts'

/** Where the installer writes the migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source: plain data, so it can be cached with `node strut config:cache`.
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// Mail templates (@strutvane/mail-templates): transactional mails each team can reword.
// Every value has a safe default; delete what you don't change.
//
// Declare templates in code with defineMailTemplate() and register them in a provider's boot():
// mailTemplates().register(welcome). Who may edit, publish and send tests:
// app/policies/mail-template.policy.ts (nobody, until you say who).
import { defineConfig } from '@strutvane/framework'

export default defineConfig(() => ({
  /** The locale mails use when none is given. */
  defaultLocale: 'en',
  /** The last locale tried (every registered template needs a default in it). */
  fallbackLocale: 'en',
  /** Locales teams may edit, for example ['en', 'de', 'pt-BR']; null: those each template has a default in. */
  locales: null,
  /** Saved versions kept per template and locale (the oldest unpublished go first). */
  maxVersions: 50,
  /** The largest HTML or text part a team may save, in bytes. */
  maxTemplateBytes: 100_000,
  /** The largest rendered part, in bytes. */
  maxRenderedBytes: 1_000_000,
  /** The most items a list variable may hold. */
  maxListItems: 200,
  /** Test mails one user may send per minute. */
  testMailsPerMinute: 5,
  /** The mailer test mails use (a name from config/mail.ts); null is the default mailer. */
  testMailer: null,
  /** Where the JSON API is served (its last segment starts with _ so it never meets a resource). */
  path: '/api/_mail-templates',
}))
`

/**
 * The policy's source: denies everyone until the app says who may do what.
 *
 * @example
 * await fs.write(POLICY_PATH, POLICY_SOURCE)
 */
export const POLICY_SOURCE: string = `// Who may see and edit mail templates (@strutvane/mail-templates). Deny by default: nobody may,
// until you say who. Templates are per team (tenant): every check already runs inside the
// caller's team.
//
//   viewAny   GET /api/_mail-templates (the list) and the history
//   view      one template: its variables, defaults, versions and previews of saved wording
//   update    save a new version (it is not sent until it is published) and preview drafts
//   publish   publish a version (also rollback to an older one) and unpublish
//   sendTest  send a test mail (sample data only) to the address in template.to; consider
//             allowing only the user's own address or your own domain
//
// The template is { key, locale } (and to for sendTest), so you can limit who edits which mails,
// for example: template.key.startsWith('billing.') only for owners.
import type { AuthUser } from '@strutvane/framework'

interface MailTemplate {
  readonly key: string
  readonly locale?: string
  readonly to?: string
}

export default class MailTemplatePolicy {
  viewAny(user: AuthUser | null): boolean {
    // For example: return user !== null && user.roles.includes('admin')
    void user
    return false
  }

  view(user: AuthUser | null, template: MailTemplate): boolean {
    void user
    void template
    return false
  }

  update(user: AuthUser | null, template: MailTemplate): boolean {
    void user
    void template
    return false
  }

  publish(user: AuthUser | null, template: MailTemplate): boolean {
    void user
    void template
    return false
  }

  sendTest(user: AuthUser | null, template: MailTemplate): boolean {
    // template.to has a lower-case (punycode) domain. For example, only your own domain:
    // return user !== null && (template.to ?? '').endsWith('@your-company.example')
    void user
    void template
    return false
  }
}
`

const TENANT_COLUMN = /^[a-z][a-z0-9_]{0,62}$/

function tenantLine(tenancy: boolean, column: string): string {
  if (!TENANT_COLUMN.test(column))
    throw new TypeError('The tenant column must be a lowercase column name, such as tenant_id.')
  return tenancy ? `        t.tenant('${column}')\n` : ''
}

/**
 * The migration's source. With tenancy on, both tables get the tenant column, so the ORM scopes
 * them, the unique indexes include the team, the foreign key becomes composite (a version can't
 * point at another team's template) and PostgreSQL enables row-level security (ADR-0007).
 *
 * @example
 * await fs.write(MIGRATION_PATH, migrationSource(true))
 */
export function migrationSource(tenancy: boolean, column = 'tenant_id'): string {
  const tenant = tenantLine(tenancy, column)
  return `import { migration } from '@strutvane/framework/schema'

// The tables of @strutvane/mail-templates. mail_templates: one row per (key, locale) a team has
// saved, pointing at the version it sends (published_version; NULL sends the code default).
// mail_template_versions: immutable saved versions. { internal: true }: no generated API or
// screen; they are written only through @strutvane/mail-templates, which checks every template.
export default migration({
  up(schema) {
    schema.create(
      'mail_templates',
      (t) => {
        t.id()
${tenant}        t.string('key', 150)
        t.string('locale', 35)
        t.integer('published_version').nullable()
        t.integer('latest_version').default(0)
        t.timestamps()
        t.unique(['key', 'locale'])
      },
      { internal: true },
    )
    schema.create(
      'mail_template_versions',
      (t) => {
        t.id()
${tenant}        t.foreignId('template_id').constrained('mail_templates').cascadeOnDelete()
        t.integer('version')
        t.string('subject', 255)
        t.mediumText('html')
        t.mediumText('text').nullable()
        t.string('author_id', 64).nullable()
        t.timestamps()
        t.unique(['template_id', 'version'])
      },
      { internal: true },
    )
  },
  down(schema) {
    schema.dropIfExists('mail_template_versions')
    schema.dropIfExists('mail_templates')
  },
})
`
}
