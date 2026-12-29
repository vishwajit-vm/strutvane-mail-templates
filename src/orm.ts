/**
 * The one bridge from the framework's ORM to the narrow shapes this package uses.
 *
 * **Why a bridge?** `Model(table)` is typed against the app's generated `TableRegistry`, which a
 * package can't see (and must not augment). So the package calls `Model` through this one audited
 * cast and describes only the members it calls (the same bridge as `@strutvane/tags`; the
 * framework's `packageModel(table)` will replace it, RFC-0029 item 8, RFC-0036 §10 gap 7). At
 * run time it is the real ORM: tenant scope, row-level security on PostgreSQL, casts, the
 * connection of the current app.
 *
 * @module
 */
import { Model } from '@strutvane/framework/database'

/** The overrides table: one row per (team, key, locale). */
export const TEMPLATES_TABLE = 'mail_templates'

/** The versions table: one immutable row per saved version. */
export const VERSIONS_TABLE = 'mail_template_versions'

/** A row as a model instance: its columns as properties. */
export interface MutableRow {
  readonly [column: string]: unknown
  save(): Promise<unknown>
  delete(): Promise<void>
}

/**
 * The query-builder members this package uses.
 *
 * @example
 * await Version.query().where('template_id', 3).orderBy('version', 'desc').limit(20).get()
 */
export interface RowQuery {
  where(column: string, value: unknown): RowQuery
  where(column: string, operator: '<' | '>' | '=' | '!=', value: unknown): RowQuery
  whereIn(column: string, values: readonly unknown[]): RowQuery
  orderBy(column: string, direction: 'asc' | 'desc'): RowQuery
  limit(count: number): RowQuery
  /** Fetch only these columns, as plain rows (read-only: never `save()` or `delete()` them). */
  selectRows(...columns: string[]): RowQuery
  get(): Promise<MutableRow[]>
  first(): Promise<MutableRow | undefined>
  count(): Promise<number>
}

/**
 * The model-class members this package uses.
 *
 * @example
 * await Template.forceCreate({ key: 'account.welcome', locale: 'en', latest_version: 0 })
 */
export interface RowModel {
  readonly table: string
  query(): RowQuery
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<MutableRow>
  transaction<T>(work: () => Promise<T>): Promise<T>
  /** The table's facts from the app's schema snapshot (throws when the table is unknown). */
  info(): unknown
}

type UntypedModel = (table: string) => RowModel

const untyped = Model as unknown as UntypedModel

/**
 * A model class for one of this package's tables.
 *
 * @example
 * const Template = rowModel(TEMPLATES_TABLE)
 */
export function rowModel(table: string): RowModel {
  return untyped(table)
}
