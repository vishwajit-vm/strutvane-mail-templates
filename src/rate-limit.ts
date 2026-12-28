/**
 * The test-mail limiter: at most `perMinute` test mails per user (and team) in any 60 seconds.
 *
 * **Why its own limiter?** Send-test lets an editor make the app send mail to an address they
 * type: without a limit it is a spam relay with the app's sender reputation. The framework's
 * HTTP rate limiter counts requests per route group, not mails per user, so this counts exactly
 * what matters. It lives in memory (per process): a cluster of N processes allows N × the limit,
 * which is acceptable for a test button (RFC-0036 §6); the time comes from the framework's
 * `Clock`, so tests are exact.
 *
 * Bounded: at most {@link MAX_KEYS} users are tracked; the least recently used is forgotten first.
 *
 * @module
 */

/** The most users tracked at once. */
export const MAX_KEYS = 10_000

/** The window, in milliseconds. */
export const WINDOW_MS = 60_000

/**
 * A sliding-window limiter (see the module docs).
 *
 * @example
 * const limiter = new TestMailLimiter(5, () => clock.now())
 * if (!limiter.take('tenant:user')) return problem('mail_templates_rate_limited')
 */
export class TestMailLimiter {
  readonly #perMinute: number
  readonly #now: () => number
  readonly #sent = new Map<string, number[]>()

  constructor(perMinute: number, now: () => number) {
    this.#perMinute = perMinute
    this.#now = now
  }

  /**
   * Count one mail for `key`, if the limit allows it; `false` (and nothing counted) otherwise.
   *
   * @example
   * limiter.take('t1:u7') // true
   */
  take(key: string): boolean {
    const now = this.#now()
    const recent = (this.#sent.get(key) ?? []).filter((at) => now - at < WINDOW_MS && at <= now)
    // Re-inserting moves the key to the end: the Map's order is least recently used first.
    this.#sent.delete(key)
    if (recent.length >= this.#perMinute) {
      this.#sent.set(key, recent)
      return false
    }
    recent.push(now)
    this.#sent.set(key, recent)
    while (this.#sent.size > MAX_KEYS) {
      const oldest = this.#sent.keys().next()
      if (oldest.done === true) break
      this.#sent.delete(oldest.value)
    }
    return true
  }

  /** How many users are tracked (for tests). */
  get size(): number {
    return this.#sent.size
  }
}
