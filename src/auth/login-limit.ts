/**
 * Slows down password guessing: 5 failed sign-ins per 15 minutes for one address from one IP,
 * and 30 per 15 minutes from one IP. Memory only, so a restart clears it (acceptable for one server).
 */
const WINDOW_MS = 15 * 60_000;
const PER_EMAIL = 5;
const PER_IP = 30;
const MAX_KEYS = 20_000;

interface Bucket {
  start: number;
  count: number;
}

export interface LimitCheck {
  allowed: boolean;
  /** Seconds until another try is allowed (for Retry-After). */
  retryAfterSeconds: number;
}

export class LoginLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly clock: () => number = Date.now) {}

  check(ip: string, email: string): LimitCheck {
    const now = this.clock();
    const waits = [this.wait(`e:${ip}:${email.toLowerCase()}`, PER_EMAIL, now), this.wait(`i:${ip}`, PER_IP, now)];
    const retry = Math.max(...waits);
    return { allowed: retry === 0, retryAfterSeconds: retry };
  }

  /**
   * Checks and counts a try in one step, before the slow password check. Tries sent in parallel
   * would otherwise all pass check() before the first failure is counted. A good sign-in then
   * calls succeed(), which takes the try back.
   */
  attempt(ip: string, email: string): LimitCheck {
    const result = this.check(ip, email);
    if (result.allowed) this.fail(ip, email);
    return result;
  }

  fail(ip: string, email: string): void {
    const now = this.clock();
    if (this.buckets.size >= MAX_KEYS) this.prune(now);
    this.bump(`e:${ip}:${email.toLowerCase()}`, now);
    this.bump(`i:${ip}`, now);
  }

  /** A good sign-in clears that address's failures and takes back the try attempt() counted. */
  succeed(ip: string, email: string): void {
    this.buckets.delete(`e:${ip}:${email.toLowerCase()}`);
    const perIp = this.buckets.get(`i:${ip}`);
    if (perIp && perIp.count > 0) perIp.count -= 1;
  }

  private wait(key: string, max: number, now: number): number {
    const b = this.buckets.get(key);
    if (!b || now - b.start >= WINDOW_MS || b.count < max) return 0;
    return Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000));
  }

  private bump(key: string, now: number): void {
    const b = this.buckets.get(key);
    if (!b || now - b.start >= WINDOW_MS) this.buckets.set(key, { start: now, count: 1 });
    else b.count += 1;
  }

  private prune(now: number): void {
    for (const [key, b] of this.buckets) if (now - b.start >= WINDOW_MS) this.buckets.delete(key);
    if (this.buckets.size >= MAX_KEYS) this.buckets.clear();
  }
}
