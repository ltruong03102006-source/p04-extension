import { createStructuredError } from '@/core/errors';

export interface RateLimitConfig {
  readonly minRequestIntervalMs: number;
  readonly maxRequestsPerWindow: number;
  readonly rateLimitWindowMs: number;
}

interface SourceBucket {
  lastRequestAt: number | null;
  timestamps: number[];
  cooldownUntil: number | null;
}

export class RateLimitError extends Error {
  readonly details: ReturnType<typeof createStructuredError>;

  constructor(sourceId: string, cooldownUntilMs: number, retryAfterMs: number) {
    const details = createStructuredError({
      code: 'SOURCE_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `Source "${sourceId}" is rate limited until ${new Date(cooldownUntilMs).toISOString()}.`,
      sourceId,
      retryable: true,
      context: {
        retryAfterMs,
        cooldownUntil: new Date(cooldownUntilMs).toISOString(),
      },
    });
    super(details.message);
    this.name = 'RateLimitError';
    this.details = details;
  }
}

const waitWithAbort = (delayMs: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Cancelled while waiting for rate limit.', 'AbortError'));
      return;
    }
    if (delayMs <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled while waiting for rate limit.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

export class SourceRateLimiter {
  private readonly buckets = new Map<string, SourceBucket>();
  private readonly now: () => number;

  constructor(
    private readonly config: RateLimitConfig,
    now: () => number = () => Date.now(),
  ) {
    this.now = now;
  }

  private getBucket(sourceId: string): SourceBucket {
    let bucket = this.buckets.get(sourceId);
    if (!bucket) {
      bucket = {
        lastRequestAt: null,
        timestamps: [],
        cooldownUntil: null,
      };
      this.buckets.set(sourceId, bucket);
    }
    return bucket;
  }

  restoreCooldown(sourceId: string, cooldownUntilIso: string | null): void {
    const bucket = this.getBucket(sourceId);
    if (!cooldownUntilIso) {
      bucket.cooldownUntil = null;
      return;
    }
    const parsed = Date.parse(cooldownUntilIso);
    bucket.cooldownUntil = Number.isFinite(parsed) ? parsed : null;
  }

  applyCooldown(sourceId: string, retryAfterMs: number): number {
    const bucket = this.getBucket(sourceId);
    const until = this.now() + Math.max(0, retryAfterMs);
    if (bucket.cooldownUntil === null || until > bucket.cooldownUntil) {
      bucket.cooldownUntil = until;
    }
    return bucket.cooldownUntil;
  }

  getCooldownUntil(sourceId: string): number | null {
    const bucket = this.buckets.get(sourceId);
    if (!bucket || bucket.cooldownUntil === null) {
      return null;
    }
    if (bucket.cooldownUntil <= this.now()) {
      bucket.cooldownUntil = null;
      return null;
    }
    return bucket.cooldownUntil;
  }

  async acquire(sourceId: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      throw new DOMException('Cancelled before request acquisition.', 'AbortError');
    }

    const bucket = this.getBucket(sourceId);
    const currentNow = this.now();

    if (bucket.cooldownUntil !== null && bucket.cooldownUntil > currentNow) {
      throw new RateLimitError(
        sourceId,
        bucket.cooldownUntil,
        bucket.cooldownUntil - currentNow,
      );
    }

    bucket.timestamps = bucket.timestamps.filter(
      (timestamp) => currentNow - timestamp < this.config.rateLimitWindowMs,
    );

    let waitMs = 0;
    if (
      bucket.lastRequestAt !== null &&
      this.config.minRequestIntervalMs > 0
    ) {
      const elapsed = currentNow - bucket.lastRequestAt;
      if (elapsed < this.config.minRequestIntervalMs) {
        waitMs = Math.max(waitMs, this.config.minRequestIntervalMs - elapsed);
      }
    }

    if (bucket.timestamps.length >= this.config.maxRequestsPerWindow) {
      const oldest = bucket.timestamps[0];
      if (oldest !== undefined) {
        const windowWait = this.config.rateLimitWindowMs - (currentNow - oldest);
        waitMs = Math.max(waitMs, windowWait);
      }
    }

    if (waitMs > 0) {
      await waitWithAbort(waitMs, signal);
    }

    const grantedAt = this.now();
    bucket.lastRequestAt = grantedAt;
    bucket.timestamps.push(grantedAt);
  }
}
