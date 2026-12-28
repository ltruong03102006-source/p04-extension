import type { StructuredError } from '@/core/errors';

export interface RetryPolicyConfig {
  readonly maxRetries: number;
  readonly baseRetryDelayMs: number;
  readonly maxBackoffMs: number;
}

const NON_RETRYABLE_CATEGORIES = new Set<StructuredError['category']>([
  'CANCELLED',
  'PERMISSION_DENIED',
  'VALIDATION_ERROR',
  'INVALID_PAYLOAD',
  'IDENTITY_ERROR',
]);

export const isRetryableStructuredError = (
  error: StructuredError,
): boolean => {
  if (NON_RETRYABLE_CATEGORIES.has(error.category)) {
    return false;
  }
  return error.retryable;
};

export const extractRetryAfterMs = (error: StructuredError): number | null => {
  const raw = error.context['retryAfterMs'];
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return null;
};

export const computeRetryDelayMs = (
  attempt: number,
  config: RetryPolicyConfig,
  retryAfterMs: number | null = null,
  jitterFactor = 0.5,
): number => {
  const safeAttempt = Math.max(1, attempt);
  const exponential = config.baseRetryDelayMs * 2 ** (safeAttempt - 1);
  const capped = Math.min(config.maxBackoffMs, exponential);
  const clampedJitter = Math.min(1, Math.max(0, jitterFactor));
  const jittered = Math.round(capped * (0.8 + clampedJitter * 0.4));
  const boundedJittered = Math.min(config.maxBackoffMs, jittered);

  if (retryAfterMs !== null && retryAfterMs > boundedJittered) {
    return Math.ceil(retryAfterMs);
  }
  return Math.max(0, boundedJittered);
};
