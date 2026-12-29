/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, idempotence, a clean uninstall, and the
 * written migration replayed in the framework sandbox.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import { packageTablesIn } from '../src/install/clash.ts'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from '../src/install/stubs.ts'
import installerDefault, {
  installer,
  tenancyEnabledIn,
  tenantColumnIn,
  withoutComments,
} from '../src/installer.ts'
import { resolveSettings } from '../src/settings.ts'
import { tempDir } from './helpers/app.ts'

const PROVIDERS = `// The service providers that run at boot.
import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'

export default { app } satisfies ConfigFiles
`

const TENANCY = (
  enabled: boolean,
  column = 'tenant_id',
): string => `// Teams are off. The installer writes \`enabled: true\` when you answer yes to teams.
/* enabled: true in a block comment too */
export default {
  enabled: ${enabled},
  column: '${column}',
}
`

function skeleton(tenancy?: boolean, column?: string): string {
  const root = tempDir('mail-templates-install-')
  for (const dir of [
    'bootstrap',
    'config',
    join('database', 'migrations'),
    join('app', 'policies'),
  ])
    mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  if (tenancy !== undefined)
    writeFileSync(join(root, 'config', 'tenancy.ts'), TENANCY(tenancy, column))
  writeFileSync(join(root, '.env'), 'APP_NAME=Shop\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "shop", "private": true }\n')
  return root
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes config, policy and migration and lists the provider and config, without env keys', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, POLICY_PATH)).toBe(POLICY_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain("'mail_templates'")
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
    expect(read(root, '.env')).toBe('APP_NAME=Shop\n')
    expect(read(root, '.env.example')).toBe('APP_NAME=\n')
    expect(read(root, 'bootstrap/providers.ts')).toContain(
      "import { MailTemplatesServiceProvider } from '@strutvane/mail-templates/provider'",
    )
    expect(read(root, 'bootstrap/providers.ts')).toMatch(
      /\[AppServiceProvider, MailTemplatesServiceProvider\]/,
    )
    expect(read(root, 'config/index.ts')).toContain(
      "import mailTemplates from './mail-templates.ts'",
    )
    expect(installerDefault).toBe(installer)
  })

  it('writes a config file whose values pass the settings check and a policy that denies everything', async () => {
    const values = CONFIG_SOURCE.slice(
      CONFIG_SOURCE.indexOf('({') + 1,
      CONFIG_SOURCE.lastIndexOf('}))') + 1,
    )
      .replace(/\/\*\*.*?\*\//g, '')
      .replace(/(\d)_(\d)/g, '$1$2')
      .replace(/([a-zA-Z]+):/g, '"$1":')
      .replace(/'/g, '"')
      .replace(/,(\s*})/g, '$1')
    const settings = resolveSettings(JSON.parse(values))
    expect(settings).toEqual(resolveSettings(undefined))
    const answers = POLICY_SOURCE.match(/^ {4}return (\w+)$/gm)?.map((line) => line.trim())
    expect(answers).toEqual([
      'return false',
      'return false',
      'return false',
      'return false',
      'return false',
    ])
  })

  it('detects tenancy from config/tenancy.ts, ignoring comments; an answer wins', async () => {
    const on = skeleton(true)
    await runInstaller(installer, { projectRoot: on })
    expect(read(on, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const off = skeleton(false)
    await runInstaller(installer, { projectRoot: off })
    expect(read(off, MIGRATION_PATH)).not.toContain('t.tenant(')
    const forced = skeleton(false)
    await runInstaller(installer, { projectRoot: forced, answers: { tenancy: true } })
    expect(read(forced, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const none = skeleton()
    await runInstaller(installer, { projectRoot: none })
    expect(read(none, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('installs into a teams app whose config/tenancy.ts is the JSON create-strutvane writes (A-16)', async () => {
    const root = skeleton()
    writeFileSync(
      join(root, 'config', 'tenancy.ts'),
      '// "resolver": how a request picks its team.\nexport default {\n  "enabled": true,\n  "column": "team_id",\n  "resolver": "switcher"\n}\n',
    )
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, MIGRATION_PATH)).toContain("t.tenant('team_id')")
    const off = skeleton()
    writeFileSync(
      join(off, 'config', 'tenancy.ts'),
      'export default {\n  "enabled": false,\n  "column": "tenant_id"\n}\n',
    )
    await runInstaller(installer, { projectRoot: off })
    expect(read(off, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('uses the app’s tenant column and refuses an unsafe one', async () => {
    const root = skeleton(true, 'team_id')
    await runInstaller(installer, { projectRoot: root })
    const replay = await replayInSandbox(join(root, 'database', 'migrations'), {
      timeoutMs: 60_000,
    })
    const templates = replay.state.tables.find((table) => table.name === 'mail_templates')
    expect(templates?.columns.find((column) => column.tenant === true)?.name).toBe('team_id')
    expect(
      templates?.indexes.find((index) => index.unique && index.columns.includes('key'))?.columns,
    ).toEqual(['team_id', 'key', 'locale'])
    expect(() => migrationSource(true, "x'); drop")).toThrow(/lowercase column name/)
  })

  it('is idempotent and keeps the app’s own files', async () => {
    const root = skeleton()
    writeFileSync(join(root, CONFIG_PATH), '// mine\nexport default {}\n')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\nexport default {}\n')
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
  })

  it('uninstalls the provider and config entry, and keeps files and data', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, MIGRATION_PATH)).toContain("'mail_templates'")
  })

  it.each([false, true])(
    'the written migration replays in the framework sandbox, internal (tenancy %s)',
    async (tenancy) => {
      const root = skeleton(tenancy)
      await runInstaller(installer, { projectRoot: root })
      const replay = await replayInSandbox(join(root, 'database', 'migrations'), {
        timeoutMs: 60_000,
      })
      const templates = replay.state.tables.find((table) => table.name === 'mail_templates')
      const versions = replay.state.tables.find((table) => table.name === 'mail_template_versions')
      expect(templates?.internal).toBe(true)
      expect(versions?.internal).toBe(true)
      expect(versions?.columns.some((column) => column.tenant === true)).toBe(tenancy)
      expect(
        versions?.columns.find((column) => column.name === 'template_id')?.references,
      ).toMatchObject({
        table: 'mail_templates',
        onDelete: 'cascade',
        ...(tenancy ? { tenant: { column: 'tenant_id', parentColumn: 'tenant_id' } } : {}),
      })
    },
  )

  it.each([
    ["schema.create('mail_templates', (t) => {})", 'database/migrations/2026_01_01_x.ts'],
    [
      'await db.run(sql`CREATE TABLE IF NOT EXISTS "mail_template_versions" (id int)`)',
      'database/migrations/nested/x.ts',
    ],
    ["export class Old extends Model('Mail_Templates', {}) {}", 'app/models/old.model.ts'],
  ])('refuses a table-name clash before writing anything (%s)', async (source, path) => {
    const root = skeleton()
    mkdirSync(join(root, ...path.split('/').slice(0, -1)), { recursive: true })
    writeFileSync(join(root, ...path.split('/')), source)
    const outcome = await runInstaller(installer, { projectRoot: root }).then(
      (result) => ({ committed: result.committed, error: undefined as unknown }),
      (error: unknown) => ({ committed: false, error }),
    )
    expect(outcome.committed).toBe(false)
    expect(String(outcome.error ?? '')).toMatch(/already has a table/)
    expect(() => read(root, MIGRATION_PATH)).toThrow()
    expect(() => read(root, CONFIG_PATH)).toThrow()
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
  })

  it('does not scan again once its own migration exists (a reinstall changes nothing)', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    writeFileSync(
      join(root, 'database', 'migrations', 'z_reads.ts'),
      "export const q = db.table('mail_templates')",
    )
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
  })

  it('finds only real declarations of its tables', () => {
    expect(packageTablesIn("schema.table('mail_templates', (t) => {})")).toEqual(['mail_templates'])
    expect(packageTablesIn("schema.rename('old', 'mail_template_versions')")).toEqual([
      'mail_template_versions',
    ])
    expect(packageTablesIn("t.json('mail_templates')")).toEqual([])
    expect(packageTablesIn("schema.create('mail_templates_extra', () => {})")).toEqual([])
  })

  it('refuses a computed tenancy enabled without --tenancy or --no-tenancy', async () => {
    const root = skeleton()
    writeFileSync(
      join(root, 'config', 'tenancy.ts'),
      "export default { enabled: env.boolean('TENANCY', false), column: 'tenant_id' }\n",
    )
    const outcome = await runInstaller(installer, { projectRoot: root }).then(
      (result) => ({ committed: result.committed, error: undefined as unknown }),
      (error: unknown) => ({ committed: false, error }),
    )
    expect(outcome.committed).toBe(false)
    expect(String(outcome.error ?? '')).toMatch(/--tenancy or --no-tenancy/)
    expect(() => read(root, MIGRATION_PATH)).toThrow()
    await runInstaller(installer, { projectRoot: root, answers: { tenancy: true } })
    expect(read(root, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const off = skeleton()
    writeFileSync(
      join(off, 'config', 'tenancy.ts'),
      'const enabled = true\nexport default { enabled }\n',
    )
    await runInstaller(installer, { projectRoot: off, answers: { tenancy: false } })
    expect(read(off, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('refuses a tenancy config it cannot read (another file type) without a flag', async () => {
    const root = skeleton()
    writeFileSync(join(root, 'config', 'tenancy.js'), 'export default { enabled: false }\n')
    const outcome = await runInstaller(installer, { projectRoot: root }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(String(outcome ?? '')).toMatch(/--tenancy or --no-tenancy/)
    expect(() => read(root, MIGRATION_PATH)).toThrow()
    await runInstaller(installer, { projectRoot: root, answers: { tenancy: false } })
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('refuses when a folder is nested deeper than the scan checks', async () => {
    const root = skeleton()
    const deep = join(root, 'database', 'migrations', ...'abcdefghij'.split(''))
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'x.ts'), "schema.create('mail_templates', () => {})")
    const outcome = await runInstaller(installer, { projectRoot: root }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(String(outcome ?? '')).toMatch(/nested more than 8 folders deep/)
    expect(() => read(root, MIGRATION_PATH)).toThrow()
  })

  it('reads enabled only as one plain literal; anything else is computed', () => {
    expect(tenancyEnabledIn('export default { enabled: true }')).toBe(true)
    expect(tenancyEnabledIn('export default { enabled: false as const }')).toBe(false)
    // No enabled at all: it may come from a shared object, so the installer can't tell.
    expect(tenancyEnabledIn("export default { column: 'team_id' }")).toBe('computed')
    expect(tenancyEnabledIn('export default defineTenancy(shared)')).toBe('computed')
    // Computed, template-literal and spread keys; two spellings of the same key.
    expect(tenancyEnabledIn('export default { "enabled": false, enabled: false }')).toBe('computed')
    expect(tenancyEnabledIn('export default { \'enabled\': true, "enabled": true }')).toBe(
      'computed',
    )
    expect(tenancyEnabledIn('export default { `enabled`: true }')).toBe('computed')
    expect(tenancyEnabledIn('export default { ["enabled"]: true }')).toBe('computed')
    expect(tenancyEnabledIn('export default { [enabled]: true }')).toBe('computed')
    expect(tenancyEnabledIn('export default { enabled: false, ...shared }')).toBe('computed')
    expect(tenancyEnabledIn("({ enabled: process.env['T'] === '1' })")).toBe('computed')
    expect(tenancyEnabledIn('({ enabled })')).toBe('computed')
    expect(tenancyEnabledIn('({ column, enabled, })')).toBe('computed')
    expect(tenancyEnabledIn('({ enabled: true, other: { enabled: false } })')).toBe('computed')
    // Another key that merely ends in "enabled" is not it.
    expect(tenancyEnabledIn('({ rlsEnabled: x, enabled: true })')).toBe(true)
  })

  it('reads quoted keys as plainly as bare ones: the JSON create-strutvane writes (A-16)', () => {
    // create-strutvane 0.5.7's tenancyConfig() output for a teams app, byte for byte.
    const written = `// Teams: each customer company sees only its own data. Isolation: the ORM tenant scope, plus PostgreSQL row-level security as a second lock.
// \`node strut migrate\` and \`db:seed\` read this file directly, so keep it plain data.
// "resolver": how a request picks its team (the in-app team switcher, or the subdomain).
export default {
  "enabled": true,
  "column": "tenant_id",
  "resolver": "switcher"
}
`
    expect(tenancyEnabledIn(withoutComments(written))).toBe(true)
    expect(tenantColumnIn(withoutComments(written))).toBe('tenant_id')
    // Double, single and no quotes; both values.
    for (const key of ['"enabled"', "'enabled'", 'enabled']) {
      expect(tenancyEnabledIn(`export default { ${key}: true }`)).toBe(true)
      expect(tenancyEnabledIn(`export default { ${key}: false }`)).toBe(false)
    }
    // Whitespace: none, tabs, a line break before the value, CRLF line ends, last property.
    expect(tenancyEnabledIn('export default {"enabled":true,"column":"t"}')).toBe(true)
    expect(tenancyEnabledIn('export default {\t"enabled"\t:\ttrue\t}')).toBe(true)
    expect(tenancyEnabledIn('export default {\n  "enabled":\n    false\n}')).toBe(false)
    expect(
      tenancyEnabledIn('export default {\r\n  "column": "t",\r\n  "enabled": true\r\n}\r\n'),
    ).toBe(true)
    // Comments that mention the key are not code, quoted or not.
    expect(
      tenancyEnabledIn(
        withoutComments(
          '// "enabled": true\n/* \'enabled\': true */\nexport default { "enabled": false }',
        ),
      ),
    ).toBe(false)
    // Mismatched quotes, a longer name and the word inside another string are not the key.
    expect(tenancyEnabledIn('export default { "enabled\': true }')).toBe('computed')
    expect(tenancyEnabledIn('export default { "rlsEnabled": true, "isenabled": true }')).toBe(
      'computed',
    )
    expect(tenancyEnabledIn('export default { "note": "enabled: true", "enabled": false }')).toBe(
      false,
    )
    // A computed value stays computed with a quoted key.
    expect(tenancyEnabledIn('export default { "enabled": env.boolean("T") }')).toBe('computed')
  })

  it('reads the tenant column with a bare or quoted key, else none', () => {
    expect(tenantColumnIn('export default { "column": "team_id" }')).toBe('team_id')
    expect(tenantColumnIn("export default { 'column': 'team_id' }")).toBe('team_id')
    expect(tenantColumnIn("export default { column: 'team_id' }")).toBe('team_id')
    expect(tenantColumnIn('export default {\n\t"column" :\n "org_id"\n}')).toBe('org_id')
    expect(tenantColumnIn('export default { "column": "team_id\' }')).toBeUndefined()
    expect(
      tenantColumnIn('export default { "tenantColumn": "x", "column": env("C") }'),
    ).toBeUndefined()
    expect(tenantColumnIn('export default { "column": "Team-Id" }')).toBeUndefined()
  })

  it('removes comments but not a // inside a string', () => {
    const code = withoutComments(
      '/* enabled: true */ const u = \'https://x.test\' // enabled: true\nexport default { enabled: false, note: "a//b", t: `c//d` }',
    )
    expect(code).not.toContain('enabled: true')
    expect(code).toContain("'https://x.test'")
    expect(tenancyEnabledIn(code)).toBe(false)
    // Before: everything after the // in the URL was dropped, hiding a second enabled.
    expect(
      tenancyEnabledIn(
        withoutComments("const u = 'https://x.test'; export default { enabled: true }\n"),
      ),
    ).toBe(true)
    expect(withoutComments("'a\\'b' // c")).toBe("'a\\'b' ")
    expect(withoutComments('x /* open')).toBe('x ')
  })
})
