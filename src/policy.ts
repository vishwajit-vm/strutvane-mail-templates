/**
 * Who may do what with mail templates: the app's policy decides, through the framework's
 * `PolicyRegistry`, and every doubt denies (blueprint §5.2; ADR-0008's spirit: only a literal
 * `true` allows).
 *
 * The policy target is `MailTemplate` (`app/policies/mail-template.policy.ts`, or
 * `registry.register({ name: 'MailTemplate' }, policy)`), with the abilities `viewAny`, `view`,
 * `update`, `publish` and `sendTest`. All but `viewAny` see the template (`{ key, locale }`, and
 * `sendTest` the recipient `to`), so an
 * app can say "only owners edit `billing.*`". No policy, no such method, an error or any answer
 * but `true` denies.
 *
 * @module
 */
import type { AuthUser, PolicyRegistry, PolicyTarget } from '@strutvane/framework'

/** The policy target for mail templates. */
export const MAIL_TEMPLATE_TARGET: PolicyTarget = Object.freeze({ name: 'MailTemplate' })

/** The abilities on mail templates. */
export type MailTemplateAbility = 'viewAny' | 'view' | 'update' | 'publish' | 'sendTest'

/**
 * What a policy sees: the template's key and, for per-locale actions, the locale.
 *
 * @example
 * const subject: MailTemplateSubject = { key: 'account.welcome', locale: 'en' }
 */
export interface MailTemplateSubject {
  readonly key: string
  readonly locale?: string
  /** For `sendTest`: the address the test mail would go to (limit it to the team's own users). */
  readonly to?: string
}

/**
 * May `user` do `ability` (to `subject`, when given)? Errors deny.
 *
 * @example
 * await mayTemplate(registry, 'publish', ctx.user, { key: 'account.welcome', locale: 'en' })
 */
export async function mayTemplate(
  registry: PolicyRegistry,
  ability: MailTemplateAbility,
  user: AuthUser | null,
  subject?: MailTemplateSubject,
): Promise<boolean> {
  try {
    const answer =
      subject === undefined
        ? await registry.allows(MAIL_TEMPLATE_TARGET, ability, user)
        : await registry.allows(MAIL_TEMPLATE_TARGET, ability, user, Object.freeze({ ...subject }))
    return answer === true
  } catch {
    return false
  }
}
