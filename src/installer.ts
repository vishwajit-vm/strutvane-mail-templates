/**
 * `@strutvane/mail-templates/installer`: what `node strut install:mail-templates` (and
 * `node strut add mail-templates`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/mail-templates.ts` and `app/policies/mail-template.policy.ts` (never
 *    overwriting yours);
 * 2. writes the `create_mail_templates_tables` migration (fixed name: installing twice never
 *    makes a second copy), with the tenant column when the app has tenancy (`--tenancy` /
 *    `--no-tenancy`, else `config/tenancy.ts` saying `enabled: true`, key bare or quoted as the
 *    create-strutvane installer writes it). Before it does, it
 *    **refuses** (and changes nothing) when the app already declares a table named
 *    `mail_templates` or `mail_template_versions` (`install/clash.ts`), or when
 *    `config/tenancy.ts` computes `enabled` (from the environment, say) and neither flag says
 *    which: a tenancy app must never get tables without the tenant column by accident (RFC-0036
 *    §9, RFC-0029);
 * 3. lists `MailTemplatesServiceProvider` in `bootstrap/providers.ts` and `mailTemplates` in
 *    `config/index.ts`.
 *
 * No `.env` keys: nothing here depends on the environment (mail transport settings are the
 * framework's). Every step is idempotent and independent of other packages, so the install order
 * never changes the result (ECOSYSTEM rule 3).
 *
 * Uninstall removes the provider and the config-index entry, and keeps the files, the migration
 * and the tables (dropping data is a migration's decision, never a side effect).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import { assertNoTableClash, MailTemplatesInstallError } from './install/clash.ts'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from './install/stubs.ts'

const PROVIDER = {
  specifier: '@strutvane/mail-templates/provider',
  name: 'MailTemplatesServiceProvider',
}
const CONFIG = { specifier: './mail-templates.ts', name: 'mailTemplates' }

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop', answers: { tenancy: true } })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/mail-templates',
  description: 'Mail templates: config, policy, migration and provider',
  async install(ctx: DevkitInstallContext): Promise<void> {
    // The refusals come first, before anything is staged (fail closed). Once our migration exists
    // the tables are ours, so a second install neither scans nor re-decides tenancy.
    const migration = (await ctx.fs.exists(MIGRATION_PATH))
      ? undefined
      : await (async () => {
          await assertNoTableClash(ctx.projectRoot, [MIGRATION_PATH])
          return tenancyOf(ctx)
        })()
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, POLICY_PATH, POLICY_SOURCE)
    if (migration !== undefined) {
      const { tenancy, column } = migration
      await ctx.fs.write(MIGRATION_PATH, migrationSource(tenancy, column))
      ctx.log.info(
        tenancy
          ? `Tenancy is on: templates are kept per team (column ${column}, row-level security on PostgreSQL).`
          : 'Tenancy is off: templates are shared by the whole app. If the app has teams, run install:mail-templates --tenancy before migrating.',
      )
    }
    await ctx.app.addProvider(PROVIDER)
    await ctx.app.addConfig(CONFIG)
    ctx.log.info('Run `node strut migrate` to create the mail template tables.')
    ctx.log.info(
      'Declare templates with defineMailTemplate(), register them with mailTemplates().register() in a provider, and say who may edit them in app/policies/mail-template.policy.ts.',
    )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    await ctx.app.removeProvider(PROVIDER)
    await ctx.app.removeConfig(CONFIG)
    ctx.log.info(
      `Kept ${CONFIG_PATH}, ${POLICY_PATH}, the migration and the tables. Remove them yourself if you no longer need them.`,
    )
  },
}

export default installer

async function writeOnce(ctx: DevkitInstallContext, path: string, source: string): Promise<void> {
  if (await ctx.fs.exists(path)) ctx.log.info(`${path} exists; kept as it is.`)
  else await ctx.fs.write(path, source)
}

/** Other spellings of the tenancy config the installer can't read: their presence means "unknown". */
const OTHER_TENANCY_FILES: readonly string[] = Object.freeze(
  ['js', 'mjs', 'cjs', 'mts', 'cts'].map((extension) => `config/tenancy.${extension}`),
)

/**
 * Does the app use tenancy, and with which column? An explicit answer (`--tenancy` /
 * `--no-tenancy`) wins; otherwise `config/tenancy.ts` (no file: off), and its `column` (default
 * `tenant_id`).
 *
 * @throws MailTemplatesInstallError `tenancy_unknown` when the file doesn't say `enabled: true`
 * or `enabled: false` plainly (bare or quoted key) (it computes it, spreads another object, or is another file type)
 * and no flag was given
 */
async function tenancyOf(
  ctx: DevkitInstallContext,
): Promise<{ readonly tenancy: boolean; readonly column: string }> {
  const exists = await ctx.fs.exists('config/tenancy.ts')
  const code = exists ? withoutComments(await ctx.fs.read('config/tenancy.ts')) : ''
  const column = tenantColumnIn(code) ?? 'tenant_id'
  const answer = ctx.answers['tenancy']
  if (typeof answer === 'boolean') return { tenancy: answer, column }
  let enabled: boolean | 'computed' = exists ? tenancyEnabledIn(code) : false
  if (!exists)
    for (const other of OTHER_TENANCY_FILES) if (await ctx.fs.exists(other)) enabled = 'computed'
  if (enabled === 'computed')
    throw new MailTemplatesInstallError(
      'tenancy_unknown',
      'install:mail-templates stopped: config/tenancy does not say enabled: true or enabled: false plainly (it computes it, say from the environment), so the installer cannot tell whether the tables need a tenant column. Run it again with --tenancy or --no-tenancy. Nothing was changed.',
    )
  return { tenancy: enabled, column }
}

/**
 * A property key spelled plainly: bare, or as a `'single'` or `"double"` quoted literal (the
 * create-strutvane installer writes `config/tenancy.ts` as JSON, so its keys are `"enabled"` and
 * `"column"`, acceptance A-16). The lookarounds keep a longer name (`rlsEnabled`, `x.enabled`)
 * and a word inside another string (`"note": "enabled: true"`) from matching; the backreference
 * makes the closing quote match the opening one. Group 1 is the key's quote.
 */
function plainKey(name: string): string {
  return `(?<![\\w$.'"])(?:(['"])${name}\\1|${name}(?![\\w$'"]))\\s*:`
}

const ENABLED_VALUE = new RegExp(`${plainKey('enabled')}\\s*([^,}\\n]*)`, 'g')
const TENANT_COLUMN = new RegExp(`${plainKey('column')}\\s*(['"])([a-z][a-z0-9_]{0,62})\\2`)

/**
 * The tenant column `config/tenancy.ts` (comments removed) names, bare or quoted key, or
 * `undefined` when it names none the installer can read (the caller falls back to `tenant_id`,
 * and the migration builder refuses an unsafe name). Pure.
 *
 * @example
 * tenantColumnIn('export default { "enabled": true, "column": "team_id" }') // 'team_id'
 */
export function tenantColumnIn(code: string): string | undefined {
  return TENANT_COLUMN.exec(code)?.[3]
}

/**
 * What `config/tenancy.ts` (comments removed) says about `enabled`: `true` or `false` only when
 * it holds exactly one `enabled: true` or `enabled: false` with a plain key (bare, `'enabled'`
 * or `"enabled"`, so the JSON the create-strutvane installer writes is read too) and nothing that
 * could set it another way (a spread, a computed or template-literal key, a shorthand property);
 * `computed` for anything else, a file without `enabled` included (it may come from a shared
 * object). Fails closed: a wrong `false` would give a tenancy app tables without the tenant
 * column. Pure.
 *
 * @example
 * tenancyEnabledIn("export default defineConfig(() => ({ enabled: true }))") // true
 * tenancyEnabledIn('export default {\n  "enabled": true,\n  "column": "tenant_id"\n}') // true
 * tenancyEnabledIn("({ enabled: env.boolean('TENANCY') })") // 'computed'
 */
export function tenancyEnabledIn(code: string): boolean | 'computed' {
  // A spread can set enabled from elsewhere; a computed (`[...]`) or template-literal key is
  // enabled in disguise.
  if (code.includes('...') || /`enabled`|\[\s*['"`]?enabled/.test(code)) return 'computed'
  const values = [...code.matchAll(ENABLED_VALUE)].map((match) =>
    (match[2] ?? '').trim().replace(/ as const$/, ''),
  )
  // A shorthand property (`{ enabled }`, `{ column, enabled, }`) reads a variable.
  if (/[{,]\s*enabled\s*[,}]/.test(code) || values.length !== 1) return 'computed'
  if (values[0] === 'true') return true
  if (values[0] === 'false') return false
  return 'computed'
}

/**
 * Remove line and block comments outside string literals (the skeleton's own comment mentions
 * `enabled: true` in prose; a `//` inside a string is not a comment). One linear pass.
 */
export function withoutComments(code: string): string {
  let out = ''
  let index = 0
  let quote: string | undefined
  while (index < code.length) {
    const char = code[index] ?? ''
    const next = code[index + 1] ?? ''
    if (quote !== undefined) {
      out += char
      if (char === '\\') {
        out += next
        index += 2
        continue
      }
      if (char === quote) quote = undefined
      index++
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      out += char
      index++
      continue
    }
    if (char === '/' && next === '/') {
      const end = code.indexOf('\n', index)
      index = end === -1 ? code.length : end
      continue
    }
    if (char === '/' && next === '*') {
      const end = code.indexOf('*/', index + 2)
      index = end === -1 ? code.length : end + 2
      continue
    }
    out += char
    index++
  }
  return out
}
