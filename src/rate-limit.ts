/**
 * The test-mail limiter: at most `perMinute` test mails per user (and team) in a minute, and as
 * many per recipient mailbox (across users and teams, so several accounts together can't flood one
 * mailbox) (RFC-0036 §7).
 *
 * **Why count test mails at all?** Send-test lets an editor make the app send mail to an address
 * they type: without a limit it is a spam relay with the app's sender reputation. The framework's
 * HTTP rate limiter counts requests per route group, not mails per user and per recipient, so this
 * counts exactly what matters.
 *
 * **Where the counts live:** in the framework's rate-limit store (`RateLimitStoreToken`, the app's
 * cache, the same counters the `throttle` middleware uses), so every process that shares the cache
 * shares the limit. A per-process store (the memory cache) gets one boot warning from the
 * provider: a cluster of N processes then allows N × the limit.
 *
 * **What the keys say:** nothing readable. Each key is an HMAC (SHA-256, 128 bits) of the
 * normalised address, or of the team and user id, under a key derived from the app key with
 * `KeyringToken.derive('mail-templates.rate-limit')`: the cache never holds a recipient address,
 * and the same address maps to the same key in every process.
 *
 * Fixed windows: the first mail starts a 60-second counter. A refused mail counts against nobody
 * else: the counters it raised below the limit are given back. The counter that went over the
 * limit keeps its extra unit (that window is used up anyway, and its expiry never moves), and a
 * give-back never leaves a counter below zero: one landing after the window expired would start
 * the next window negative and raise its limit.
 *
 * @module
 */
import { createHmac } from 'node:crypto'
import type { CacheStore } from '@strutvane/framework'

/** The window, in seconds. */
export const WINDOW_SECONDS = 60

/** The prefix of every key this package counts under. */
export const RATE_KEY_PREFIX = 'mail-templates:test:'

/** The keyring purpose the HMAC key is derived for. */
export const RATE_KEY_PURPOSE = 'mail-templates.rate-limit'

/**
 * A keyed hash (HMAC-SHA256, 128 bits as hex): how users and addresses appear in cache keys.
 *
 * @example
 * keyedHash(secret, 'to\u0000ada@example.com') // '3f2a…' (32 hex characters)
 */
export function keyedHash(secret: Uint8Array, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex').slice(0, 32)
}

/**
 * The limiter (see the module docs).
 *
 * @example
 * const limiter = new TestMailLimiter(5, () => app.make(RateLimitStoreToken), secret)
 * if (!(await limiter.take(tenant, user.id, 'ada@example.com'))) return problem('mail_templates_rate_limited')
 */
export class TestMailLimiter {
  readonly #perMinute: number
  readonly #store: () => CacheStore
  readonly #secret: Uint8Array

  /**
   * `store` is resolved per call, so a store bound after boot (tests, Redis) is used. `secret` is
   * the same in every process (derived from the app key), so the counts agree.
   */
  constructor(perMinute: number, store: () => CacheStore, secret: Uint8Array) {
    this.#perMinute = perMinute
    this.#store = store
    this.#secret = secret
  }

  /**
   * The cache keys a test mail counts under: one for the user in their team, one for the
   * recipient's mailbox (see {@link recipientKey}).
   *
   * @example
   * limiter.keys('t1', '7', 'Ada+x@Example.com') // ['mail-templates:test:user:…', 'mail-templates:test:to:…']
   */
  keys(tenant: string | undefined, userId: string, to: string): readonly string[] {
    return [
      `${RATE_KEY_PREFIX}user:${keyedHash(this.#secret, `user\u0000${tenant ?? ''}\u0000${userId}`)}`,
      `${RATE_KEY_PREFIX}to:${keyedHash(this.#secret, `to\u0000${recipientKey(to)}`)}`,
    ]
  }

  /**
   * Count one test mail for the user and the recipient, if both are under the limit; `false` (and
   * nothing counted) otherwise.
   *
   * @example
   * await limiter.take('t1', '7', 'ada@example.com') // true
   */
  async take(tenant: string | undefined, userId: string, to: string): Promise<boolean> {
    const store = this.#store()
    // Keys counted below the limit: the only ones a refusal or a failure gives back.
    const counted: string[] = []
    try {
      for (const key of this.keys(tenant, userId, to)) {
        const count = await store.increment(key, 1, WINDOW_SECONDS)
        if (count > this.#perMinute) {
          await giveBack(store, counted)
          return false
        }
        counted.push(key)
      }
    } catch (error) {
      await giveBack(store, counted)
      throw error
    }
    return true
  }
}

/**
 * Give back the units a refused (or failed) mail took below the limit; best effort, a missed one
 * only expires. A give-back that lands after its window expired would start the next window at
 * -1: it is undone at once, so no counter stays below zero.
 */
async function giveBack(store: CacheStore, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    const left = await store.increment(key, -1, WINDOW_SECONDS).catch(() => 0)
    if (left < 0) await store.increment(key, -left, WINDOW_SECONDS).catch(() => undefined)
  }
}

/** Domains where dots in the local part don't matter and that are one mailbox together. */
const DOTLESS_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com'])

/**
 * The per-recipient key of an address, so spellings of one mailbox share one budget: the local
 * part lower-cased and without a `+suffix`, the domain lower-cased and without a trailing dot;
 * for Gmail, dots in the local part dropped and `googlemail.com` read as `gmail.com`. Only the
 * key: the mail goes to the address as typed.
 *
 * @example
 * recipientKey('A.da+test@GoogleMail.com.') // 'ada@gmail.com'
 */
export function recipientKey(address: string): string {
  const at = address.lastIndexOf('@')
  let local = address.slice(0, at).toLowerCase()
  let domain = address
    .slice(at + 1)
    .toLowerCase()
    .replace(/\.+$/, '')
  const plus = local.indexOf('+')
  if (plus > 0) local = local.slice(0, plus)
  if (DOTLESS_DOMAINS.has(domain)) {
    local = local.replaceAll('.', '')
    domain = 'gmail.com'
  }
  return `${local}@${domain}`
}
