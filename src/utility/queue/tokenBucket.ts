/**
 * @brief A leaky/token bucket used to pace outgoing Discord API calls.
 *
 * Tokens refill continuously (not in bursts), which smooths traffic instead of
 * releasing a full batch every window and then sitting idle. `waitMs` exposes how
 * long the caller would need to wait before a token becomes available, so the
 * queue can schedule a wake-up instead of busy looping.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;

  /**
   * @param capacity      Maximum tokens that can accumulate. Also the burst size.
   * @param windowMs      Time window the limit is expressed over.
   * @param limit         Number of tokens granted per window.
   */
  constructor(
    public readonly capacity: number,
    private readonly windowMs: number,
    private readonly limit: number,
  ) {
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }

  /** Milliseconds between two refills of a single token. */
  private get intervalMs(): number {
    return this.windowMs / Math.max(1, this.limit);
  }

  private refill(now: number): void {
    if (now <= this.lastRefill) return;
    const elapsed = now - this.lastRefill;
    this.tokens = Math.min(
      this.capacity,
      this.tokens + elapsed / this.intervalMs,
    );
    this.lastRefill = now;
  }

  /** Refill, then report whether a token is currently available. */
  canTake(now: number = Date.now()): boolean {
    this.refill(now);
    return this.tokens >= 1;
  }

  /** Refill and consume one token. Callers should check `canTake` first. */
  take(now: number = Date.now()): void {
    this.refill(now);
    this.tokens = Math.max(0, this.tokens - 1);
  }

  /**
   * @brief Milliseconds until the next token, or 0 when one is available now.
   */
  waitMs(now: number = Date.now()): number {
    this.refill(now);
    if (this.tokens >= 1) return 0;

    // A cool-down pushes `lastRefill` into the future, so nothing refills until
    // that moment has passed and only then does the regular interval resume.
    const blockedFor = Math.max(0, this.lastRefill - now);
    return Math.ceil(blockedFor + (1 - this.tokens) * this.intervalMs);
  }

  /**
   * @brief Block the bucket for a while after Discord answered with a 429.
   *
   * Drains the tokens and pushes the refill clock forward so no other job on the
   * same key can fire before `retryAfterMs` has elapsed.
   */
  coolDown(retryAfterMs: number, now: number = Date.now()): void {
    this.refill(now);
    this.tokens = 0;
    this.lastRefill = now + Math.max(0, retryAfterMs);
  }

  /** True when no tokens have been spent recently (the bucket is at capacity). */
  get isFull(): boolean {
    this.refill(Date.now());
    return this.tokens >= this.capacity;
  }

  /** Tokens currently available (primarily for diagnostics). */
  get available(): number {
    this.refill(Date.now());
    return Number(this.tokens.toFixed(2));
  }
}
