/**
 * The table-name check `node strut install:mail-templates` runs before it writes anything
 * (RFC-0036 §9, follow-up 6): the package's two tables have **fixed names**, and
 * when the app already declares a table with one of them the installer **refuses**, naming the
 * clash and the fix. It never shares or overwrites that table.
 *
 * **Why refuse:** sharing the app's table would mix its rows with ours, and a second
 * `schema.create(…)` would fail at `node strut migrate`, after the install already "succeeded".
 * Refusing up front leaves the app exactly as it was.
 *
 * **What counts as declaring a table** (in every `.ts`/`.mts`/`.js`/`.mjs` file under
 * `database/migrations/` and `app/models/`, at any depth):
 * - a schema or query-builder call on it: `schema.create('mail_templates', …)`,
 *   `schema.createTable(…)`, `schema.table(…)`, either name in `schema.rename(…)`, `db.table(…)`;
 * - a model on it: `Model('mail_templates', …)`;
 * - raw SQL creating it: `CREATE TABLE [IF NOT EXISTS] mail_templates` (quoted or
 *   schema-qualified too).
 *
 * Linked folders and files are followed (to a bounded depth, so a link loop ends). The package's
 * own migration is skipped, so running the installer again still changes nothing.
 * **Fail closed:** a folder, file or link that exists but can't be read refuses the install too:
 * an unchecked file could hold the clash.
 *
 * **Not covered:** names built at run time (template literals with values, string
 * concatenation) and other packages' migrations under `node_modules`. Those surface as a
 * failed `node strut migrate`, which changes nothing either.
 *
 * @module
 */
import type { Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { TEMPLATES_TABLE, VERSIONS_TABLE } from '../orm.ts'

/** The package's fixed table names. */
export const TABLES: readonly string[] = Object.freeze([TEMPLATES_TABLE, VERSIONS_TABLE])

/** The folders (relative to the project root) where an app declares tables. */
export const TABLE_DECLARATION_DIRS: readonly string[] = Object.freeze([
  'database/migrations',
  'app/models',
])

const SOURCE_FILE = /\.(?:[cm]?ts|[cm]?js)$/

/** How deep the scan goes below each folder (a guard against link loops, not a real limit). */
const MAX_DEPTH = 8

/** `.create('a'` / `.table('a'` / `.rename('a', 'b'`: the first one or two string arguments. */
const BUILDER_CALL =
  /\.\s*(?:create|createTable|table|rename)\s*\(\s*(['"`])([^'"`\n]+)\1(?:\s*,\s*(['"`])([^'"`\n]+)\3)?/g

/** `Model('a'`: a model class over a table. */
const MODEL_CALL = /\bModel\s*\(\s*(['"`])([^'"`\n]+)\1/g

/** `CREATE TABLE [IF NOT EXISTS] [schema.]name`, quoted with `"`, `` ` `` or `[ ]`, or bare. */
const CREATE_TABLE_SQL =
  /\bcreate\s+(?:temporary\s+|temp\s+)?table\s+(?:if\s+not\s+exists\s+)?((?:[`"[]?\w+[`"\]]?\.)?[`"[]?\w+[`"\]]?)/gi

/**
 * One table the app already declares under a name the package needs.
 *
 * @example
 * const clash: TableClash = { table: 'mail_templates', path: 'database/migrations/2026_01_01_create_mail_templates.ts' }
 */
export interface TableClash {
  readonly table: string
  /** The project-relative POSIX path of the file that declares it. */
  readonly path: string
}

/**
 * Thrown when the install must stop; its message says what clashed and how to fix it.
 *
 * @example
 * if (error instanceof MailTemplatesInstallError) log(error.message)
 */
export class MailTemplatesInstallError extends Error {
  override readonly name = 'MailTemplatesInstallError'
  /** `table_clash`, `scan_failed` or `tenancy_unknown` (stable). */
  readonly code: 'table_clash' | 'scan_failed' | 'tenancy_unknown'

  constructor(code: MailTemplatesInstallError['code'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

/** `public.Mail_Templates`, `"x"`, `` `x` ``, `[x]` → `mail_templates`. */
function bareName(name: string): string {
  const last = name.split('.').at(-1) ?? name
  return last
    .replace(/[`"[\]]/g, '')
    .trim()
    .toLowerCase()
}

/**
 * The package's table names that `source` declares, each once, in {@link TABLES} order. Pure.
 *
 * @example
 * packageTablesIn("schema.create('mail_templates', (t) => {})") // ['mail_templates']
 * packageTablesIn("t.json('mail_templates')") // []
 */
export function packageTablesIn(source: string): string[] {
  const named = new Set<string>()
  for (const match of source.matchAll(BUILDER_CALL)) {
    if (match[2] !== undefined) named.add(bareName(match[2]))
    if (match[4] !== undefined) named.add(bareName(match[4]))
  }
  for (const match of source.matchAll(MODEL_CALL))
    if (match[2] !== undefined) named.add(bareName(match[2]))
  for (const match of source.matchAll(CREATE_TABLE_SQL))
    if (match[1] !== undefined) named.add(bareName(match[1]))
  return TABLES.filter((table) => named.has(table))
}

function scanFailed(path: string, error: unknown): MailTemplatesInstallError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? 'error'
  return new MailTemplatesInstallError(
    'scan_failed',
    `install:mail-templates could not read ${path} (${code}) to check that the app has no table named like the mail templates'. Fix the permissions and run it again.`,
    { cause: error },
  )
}

async function entriesOf(root: string, dir: string): Promise<Dirent[] | undefined> {
  try {
    return await readdir(join(root, ...dir.split('/')), { withFileTypes: true })
  } catch (error) {
    // A missing folder declares nothing; any other failure is a folder we couldn't check.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw scanFailed(dir, error)
  }
}

async function scanDir(
  root: string,
  dir: string,
  skip: ReadonlySet<string>,
  depth: number,
  found: TableClash[],
): Promise<void> {
  const entries = await entriesOf(root, dir)
  if (entries === undefined) return
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${dir}/${entry.name}`
    let isDirectory = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      // Follow the link: what it points at is what the migrator will load.
      try {
        isDirectory = (await stat(join(root, ...path.split('/')))).isDirectory()
      } catch (error) {
        throw scanFailed(path, error)
      }
    }
    if (isDirectory) {
      if (entry.name === 'node_modules') continue
      // Deeper than the bound is a folder we didn't check: fail closed, like an unreadable one.
      if (depth >= MAX_DEPTH)
        throw new MailTemplatesInstallError(
          'scan_failed',
          `install:mail-templates did not check ${path}: it is nested more than ${MAX_DEPTH} folders deep (or a link loops). Move it up or remove the link, then run it again.`,
        )
      await scanDir(root, path, skip, depth + 1, found)
      continue
    }
    if (!SOURCE_FILE.test(entry.name) || skip.has(path)) continue
    let source: string
    try {
      source = await readFile(join(root, ...path.split('/')), 'utf8')
    } catch (error) {
      throw scanFailed(path, error)
    }
    for (const table of packageTablesIn(source)) found.push({ table, path })
  }
}

/**
 * Every place the app already declares one of the package's tables, in path order. `ownPaths`
 * (the package's migration) are skipped.
 *
 * @throws MailTemplatesInstallError `scan_failed` when a folder or file can't be read
 * @example
 * const clashes = await findTableClashes('/srv/crm', [MIGRATION_PATH])
 */
export async function findTableClashes(
  projectRoot: string,
  ownPaths: readonly string[],
): Promise<TableClash[]> {
  const skip = new Set(ownPaths)
  const found: TableClash[] = []
  for (const dir of TABLE_DECLARATION_DIRS) await scanDir(projectRoot, dir, skip, 0, found)
  return found
}

/**
 * Refuse the install when the app already declares one of the package's tables (fail closed).
 *
 * @throws MailTemplatesInstallError `table_clash` or `scan_failed`
 * @example
 * await assertNoTableClash(ctx.projectRoot, [MIGRATION_PATH])
 */
export async function assertNoTableClash(
  projectRoot: string,
  ownPaths: readonly string[],
): Promise<void> {
  const clashes = await findTableClashes(projectRoot, ownPaths)
  const first = clashes[0]
  if (first === undefined) return
  const others = clashes
    .slice(1)
    .map((c) => `"${c.table}" in ${c.path}`)
    .join(', ')
  throw new MailTemplatesInstallError(
    'table_clash',
    `install:mail-templates stopped: the app already has a table "${first.table}" (${first.path}). The mail templates' table names are fixed; rename the app's table, then run the install again. Nothing was changed.${others === '' ? '' : ` Also: ${others}.`}`,
  )
}
