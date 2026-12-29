/**
 * The registry of templates teams may edit: the definitions the app lists with
 * `mailTemplates().register(definition)` (usually in a provider's `boot()`).
 *
 * **Why explicit registration?** The admin must list every editable mail before any of them is
 * sent, and a template's key is the contract between code and stored versions: two different
 * definitions under one key would let a version written for one be rendered with the other's
 * data. So a key can be registered once (registering the same definition again is a no-op), and
 * every definition needs a default in the fallback locale, so there is always something to send.
 *
 * @module
 */
import type { MailTemplateDefinition } from './definition.ts'
import { MailTemplatesError } from './errors.ts'
import type { Variables } from './variables.ts'

/** The most templates one app may register. */
export const MAX_TEMPLATES = 1000

/**
 * The registry (see the module docs).
 *
 * @example
 * const registry = new MailTemplateRegistry('en')
 * registry.register(welcome)
 */
export class MailTemplateRegistry {
  readonly #fallbackLocale: string
  readonly #byKey = new Map<string, MailTemplateDefinition>()

  constructor(fallbackLocale: string) {
    this.#fallbackLocale = fallbackLocale
  }

  /**
   * List a definition as editable.
   *
   * @throws MailTemplatesError `mail_templates_invalid_definition` for a second definition under
   * a key, a missing fallback-locale default, or more than {@link MAX_TEMPLATES} templates
   * @example
   * registry.register(welcome)
   */
  register<TVariables extends Variables>(definition: MailTemplateDefinition<TVariables>): void {
    const known = this.#byKey.get(definition.key)
    if (known === (definition as unknown as MailTemplateDefinition)) return
    if (known !== undefined)
      throw new MailTemplatesError('mail_templates_invalid_definition', {
        message: `Mail template ${definition.key}: another definition is already registered under this key.`,
      })
    if (!definition.defaults.has(this.#fallbackLocale))
      throw new MailTemplatesError('mail_templates_invalid_definition', {
        message: `Mail template ${definition.key}: it needs a default in the fallback locale (${this.#fallbackLocale}).`,
      })
    if (this.#byKey.size >= MAX_TEMPLATES)
      throw new MailTemplatesError('mail_templates_invalid_definition', {
        message: `At most ${MAX_TEMPLATES} mail templates can be registered.`,
      })
    this.#byKey.set(definition.key, definition as unknown as MailTemplateDefinition)
  }

  /**
   * The definition registered under `key`.
   *
   * @example
   * registry.get('account.welcome')?.description
   */
  get(key: string): MailTemplateDefinition | undefined {
    return this.#byKey.get(key)
  }

  /**
   * Is exactly this definition registered (not merely its key)?
   *
   * @example
   * registry.has(welcome) // true
   */
  has(definition: MailTemplateDefinition<Variables>): boolean {
    return this.#byKey.get(definition.key) === definition
  }

  /**
   * Every definition, sorted by key (byte order, the same on every machine).
   *
   * @example
   * registry.all().map((definition) => definition.key)
   */
  all(): readonly MailTemplateDefinition[] {
    return [...this.#byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  }
}
