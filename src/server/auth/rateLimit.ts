export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(maxAttempts: number, windowMs: number) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  check(key: string, nowMs: number = Date.now()): RateLimitResult {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxAttempts) {
      const oldestRecent = recent[0];
      const retryAfterMs = Math.max(1000, oldestRecent + this.windowMs - nowMs);
      this.buckets.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    recent.push(nowMs);
    this.buckets.set(key, recent);

    if (this.buckets.size > 2000) {
      this.prune(nowMs);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxAttempts - recent.length),
      retryAfterSeconds: 0,
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  resetByUserId(userId: string): number {
    const suffix = `:${userId}`;
    let cleared = 0;
    for (const key of Array.from(this.buckets.keys())) {
      if (key === userId || key.endsWith(suffix)) {
        this.buckets.delete(key);
        cleared += 1;
      }
    }
    return cleared;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }
}

const registeredUserLimiters = new Set<SlidingWindowRateLimiter>();

export function registerUserRateLimiter(limiter: SlidingWindowRateLimiter): SlidingWindowRateLimiter {
  registeredUserLimiters.add(limiter);
  return limiter;
}

export function resetAllRateLimitsForUser(userId: string): number {
  let cleared = 0;
  for (const limiter of registeredUserLimiters) {
    cleared += limiter.resetByUserId(userId);
  }
  return cleared;
}
