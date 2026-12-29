import { createStructuredError } from '@/core/errors';
import {
  FireAntAuthProvider,
  isTrustedFireAntApiUrl,
} from './fireant-auth-provider';
import { FIREANT_SOURCE_ID } from './fireant-config';

export interface FireAntAuthorizedClientOptions {
  readonly authProvider: FireAntAuthProvider;
  readonly fetchImpl?: typeof fetch;
}

export class FireAntAuthorizedClient {
  private readonly authProvider: FireAntAuthProvider;
  private readonly fetchImpl: typeof fetch;

  constructor(options: FireAntAuthorizedClientOptions) {
    this.authProvider = options.authProvider;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  async requestJson(url: string, signal?: AbortSignal): Promise<unknown> {
    if (!isTrustedFireAntApiUrl(url)) {
      throw createStructuredError({
        code: 'FIREANT_UNTRUSTED_ORIGIN',
        category: 'PERMISSION_DENIED',
        message: 'Authorized request blocked for untrusted origin.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
    }

    const authHeader = await this.authProvider.getAuthorizationHeader(url);
    if (!authHeader) {
      throw createStructuredError({
        code: 'FIREANT_AUTH_REQUIRED',
        category: 'PERMISSION_DENIED',
        message: 'FireAnt authorized credential is missing or expired.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
    }

    const response = await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
      },
      ...(signal !== undefined ? { signal } : {}),
    });

    if (response.status >= 300 && response.status < 400) {
      throw createStructuredError({
        code: 'FIREANT_REDIRECT_BLOCKED',
        category: 'PERMISSION_DENIED',
        message: 'Refusing to follow redirect with Authorization header.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
    }

    if (response.status === 401) {
      this.authProvider.markAuthenticationRequired();
      throw createStructuredError({
        code: 'FIREANT_AUTH_REQUIRED',
        category: 'PERMISSION_DENIED',
        message: 'FireAnt returned HTTP 401 Unauthorized.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
    }

    if (response.status === 403) {
      this.authProvider.markPermissionRequired();
      throw createStructuredError({
        code: 'FIREANT_PERMISSION_REQUIRED',
        category: 'PERMISSION_DENIED',
        message: 'FireAnt returned HTTP 403 Forbidden.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
    }

    if (response.status === 429) {
      const header = response.headers.get('Retry-After');
      const seconds = header ? Number.parseInt(header, 10) : Number.NaN;
      throw createStructuredError({
        code: 'FIREANT_RATE_LIMITED',
        category: 'RATE_LIMITED',
        message: 'FireAnt API returned HTTP 429.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: true,
        context: { retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000 },
      });
    }

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 408;
      throw createStructuredError({
        code: `FIREANT_HTTP_${response.status}`,
        category: retryable ? 'SOURCE_UNAVAILABLE' : 'INVALID_PAYLOAD',
        message: `FireAnt API failed with HTTP ${response.status}.`,
        sourceId: FIREANT_SOURCE_ID,
        retryable,
      });
    }

    return response.json();
  }
}
