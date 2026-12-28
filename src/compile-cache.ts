/**
 * A bounded cache of compiled published versions, so a send doesn't re-run the save-time checks
 * (placeholder positions, the all-branches sanitise, the sample render) for every mail.
 *
 * **Why it can't go stale or leak:** an entry is used only when the definition is the same object
 * and the stored parts are equal to the row just read (rows are read inside the caller's tenant
 * transaction, under RLS), so a changed definition, a reused row id or another team's row can
 * never reuse an entry. Comparing the parts is linear; compiling is far more.
 *
 * @module
 */
import { type CompiledTemplate, compileParts, type PartLimits } from './compose.ts'
import type { MailTemplateDefinition } from './definition.ts'

/** The most compiled versions kept (least recently used go first). */
export const COMPILE_CACHE_SIZE = 500

/**
 * The most source the cache holds, in UTF-16 code units of the stored parts (the parsed trees
 * are of the same order): editors can publish many large versions, so the bound is by size, not
 * only by count. A version larger than an eighth of it is compiled every time instead.
 */
export const COMPILE_CACHE_UNITS = 8_000_000

/** The source of a stored version, as read from its row. */
export interface StoredParts {
  readonly subject: unknown
  readonly html: unknown
  readonly text: unknown
}

interface Entry {
  readonly definition: MailTemplateDefinition
  readonly parts: StoredParts
  readonly template: CompiledTemplate
  readonly units: number
}

/**
 * Compile stored versions, remembering the ones that pass.
 *
 * @example
 * const cache = new CompileCache(settings)
 * cache.compile(definition, '42', { subject, html, text })
 */
export class CompileCache {
  readonly #limits: PartLimits
  readonly #size: number
  readonly #maxUnits: number
  readonly #entries = new Map<string, Entry>()
  #units = 0

  constructor(
    limits: PartLimits,
    size: number = COMPILE_CACHE_SIZE,
    maxUnits: number = COMPILE_CACHE_UNITS,
  ) {
    this.#limits = limits
    this.#size = size
    this.#maxUnits = maxUnits
  }

  /** How many versions are cached (tests). */
  get size(): number {
    return this.#entries.size
  }

  /** How much source is cached, in code units (tests). */
  get units(): number {
    return this.#units
  }

  /**
   * The compiled version, or `undefined` when it no longer passes the checks (never cached).
   * `store: false` reads the cache but never adds to it (previews and test mails, which an
   * editor can repeat at will).
   *
   * @example
   * cache.compile(welcome, String(row['id']), partsOf(row))
   */
  compile(
    definition: MailTemplateDefinition,
    rowId: string,
    parts: StoredParts,
    store = true,
  ): CompiledTemplate | undefined {
    const hit = this.#entries.get(rowId)
    if (hit !== undefined && hit.definition === definition && sameParts(hit.parts, parts)) {
      this.#entries.delete(rowId)
      this.#entries.set(rowId, hit)
      return hit.template
    }
    this.#remove(rowId)
    const compiled = compileParts(definition.variables, parts, this.#limits)
    if (!compiled.ok) return undefined
    const units = unitsOf(parts)
    if (store && units <= this.#maxUnits / 8) {
      this.#entries.set(rowId, { definition, parts, template: compiled.template, units })
      this.#units += units
      while (this.#entries.size > this.#size || this.#units > this.#maxUnits) {
        const oldest = this.#entries.keys().next()
        if (oldest.done === true) break
        this.#remove(oldest.value)
      }
    }
    return compiled.template
  }

  #remove(rowId: string): void {
    const entry = this.#entries.get(rowId)
    if (entry === undefined) return
    this.#entries.delete(rowId)
    this.#units -= entry.units
  }
}

function unitsOf(parts: StoredParts): number {
  const length = (value: unknown): number => (typeof value === 'string' ? value.length : 0)
  return length(parts.subject) + length(parts.html) + length(parts.text)
}

function sameParts(a: StoredParts, b: StoredParts): boolean {
  return a.subject === b.subject && a.html === b.html && (a.text ?? null) === (b.text ?? null)
}
