/**
 * `@strutvane/mail-templates/installer`: what `node strut install:mail-templates` (and
 * `node strut add mail-templates`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/mail-templates.ts` and `app/policies/mail-template.policy.ts` (never
 *    overwriting yours);
 * 2. writes the `create_mail_templates_tables` migration (fixed name: installing twice never
 *    makes a second copy), with the tenant column when the app has tenancy (`--tenancy` /
 *    `--no-tenancy`, else `config/tenancy.ts` saying `enabled: true`);
 * 3. lists `MailTemplatesServiceProvider` in `bootstrap/providers.ts` and `mail-templates` in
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
const CONFIG = { specifier: './mail-templates.ts', name: 'mail-templates' }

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
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, POLICY_PATH, POLICY_SOURCE)
    if (!(await ctx.fs.exists(MIGRATION_PATH))) {
      const { tenancy, column } = await tenancyOf(ctx)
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

/**
 * Does the app use tenancy, and with which column? An explicit answer (`--tenancy` /
 * `--no-tenancy`) wins; otherwise `config/tenancy.ts` saying `enabled: true`, and its `column`
 * (default `tenant_id`). Comments are ignored (the skeleton's comment mentions `enabled: true`).
 */
async function tenancyOf(
  ctx: DevkitInstallContext,
): Promise<{ readonly tenancy: boolean; readonly column: string }> {
  const exists = await ctx.fs.exists('config/tenancy.ts')
  const code = exists
    ? (await ctx.fs.read('config/tenancy.ts'))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"])\/\/.*$/gm, '$1')
    : ''
  const column = /\bcolumn\s*:\s*['"]([a-z][a-z0-9_]{0,62})['"]/.exec(code)?.[1] ?? 'tenant_id'
  const answer = ctx.answers['tenancy']
  const tenancy = typeof answer === 'boolean' ? answer : /\benabled\s*:\s*true\b/.test(code)
  return { tenancy, column }
}
