import { createStructuredError } from '../errors/app-error';
import type { UrlNormalizationPolicy } from './contracts';

export const DEFAULT_TRACKING_PARAMS: readonly string[] = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
];

export class IdentityPolicyError extends Error {
  readonly code: string;
  readonly details: ReturnType<typeof createStructuredError>;

  constructor(details: ReturnType<typeof createStructuredError>) {
    super(details.message);
    this.name = 'IdentityPolicyError';
    this.code = details.code;
    this.details = details;
  }
}

export const normalizeCanonicalUrl = (
  rawUrl: string,
  policy: UrlNormalizationPolicy = {},
): string => {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new IdentityPolicyError(
      createStructuredError({
        code: 'INVALID_CANONICAL_URL',
        category: 'IDENTITY_ERROR',
        message: 'Canonical URL must not be empty.',
        retryable: false,
      }),
    );
  }

  let parsed: URL;
  try {
    parsed = policy.baseUrl
      ? new URL(trimmed, policy.baseUrl)
      : new URL(trimmed);
  } catch {
    throw new IdentityPolicyError(
      createStructuredError({
        code: 'INVALID_CANONICAL_URL',
        category: 'IDENTITY_ERROR',
        message: 'Canonical URL is malformed.',
        retryable: false,
      }),
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new IdentityPolicyError(
      createStructuredError({
        code: 'INVALID_CANONICAL_URL',
        category: 'IDENTITY_ERROR',
        message: `Unsupported URL protocol "${parsed.protocol}".`,
        retryable: false,
      }),
    );
  }

  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }

  const shouldStripTracking = policy.stripTrackingParams ?? true;
  if (shouldStripTracking) {
    const trackingSet = new Set(
      (policy.trackingParams ?? DEFAULT_TRACKING_PARAMS).map((param) =>
        param.toLowerCase(),
      ),
    );
    const keysToDelete: string[] = [];
    parsed.searchParams.forEach((_value, key) => {
      if (trackingSet.has(key.toLowerCase())) {
        keysToDelete.push(key);
      }
    });
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
  }

  if (!policy.preserveFragment) {
    parsed.hash = '';
  }

  return parsed.toString();
};
