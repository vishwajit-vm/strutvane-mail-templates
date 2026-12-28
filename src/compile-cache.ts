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
  readonly #entries = new Map<string, Entry>()

  constructor(limits: PartLimits, size: number = COMPILE_CACHE_SIZE) {
    this.#limits = limits
    this.#size = size
  }

  /** How many versions are cached (tests). */
  get size(): number {
    return this.#entries.size
  }

  /**
   * The compiled version, or `undefined` when it no longer passes the checks (never cached).
   *
   * @example
   * cache.compile(welcome, String(row['id']), partsOf(row))
   */
  compile(
    definition: MailTemplateDefinition,
    rowId: string,
    parts: StoredParts,
  ): CompiledTemplate | undefined {
    const hit = this.#entries.get(rowId)
    if (hit !== undefined && hit.definition === definition && sameParts(hit.parts, parts)) {
      this.#entries.delete(rowId)
      this.#entries.set(rowId, hit)
      return hit.template
    }
    const compiled = compileParts(definition.variables, parts, this.#limits)
    if (!compiled.ok) {
      this.#entries.delete(rowId)
      return undefined
    }
    this.#entries.delete(rowId)
    this.#entries.set(rowId, { definition, parts, template: compiled.template })
    while (this.#entries.size > this.#size) {
      const oldest = this.#entries.keys().next()
      if (oldest.done === true) break
      this.#entries.delete(oldest.value)
    }
    return compiled.template
  }
}

function sameParts(a: StoredParts, b: StoredParts): boolean {
  return a.subject === b.subject && a.html === b.html && (a.text ?? null) === (b.text ?? null)
}
