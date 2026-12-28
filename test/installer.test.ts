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
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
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
})
