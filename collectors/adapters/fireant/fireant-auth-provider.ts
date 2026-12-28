import { z } from 'zod';
import { createStructuredError, type StructuredError } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';
import { FIREANT_SOURCE_ID } from './fireant-config';

export const FIREANT_TRUSTED_API_ORIGIN = 'https://restv2.fireant.vn';
export const FIREANT_DEFAULT_VERIFY_URL =
  'https://restv2.fireant.vn/posts?type=1&offset=0&limit=1';

export const fireAntAuthSchemeSchema = z.enum(['Bearer', 'Custom']);
export type FireAntAuthScheme = z.infer<typeof fireAntAuthSchemeSchema>;

export const fireAntAuthStatusSchema = z.enum([
  'disconnected',
  'connected',
  'authentication_required',
  'permission_required',
  'expired',
]);
export type FireAntAuthStatus = z.infer<typeof fireAntAuthStatusSchema>;

export const fireAntCredentialSchema = z
  .object({
    token: z.string().min(1),
    scheme: fireAntAuthSchemeSchema,
    expiresAt: isoUtcTimestampSchema.nullable(),
    savedAt: isoUtcTimestampSchema,
  })
  .strict();

export type FireAntCredentialRecord = z.infer<typeof fireAntCredentialSchema>;

export interface FireAntCredentialStore {
  get(): Promise<FireAntCredentialRecord | null>;
  set(record: FireAntCredentialRecord): Promise<void>;
  clear(): Promise<void>;
}

export interface FireAntAuthStatusSnapshot {
  readonly status: FireAntAuthStatus;
  readonly connected: boolean;
  readonly scheme: FireAntAuthScheme | null;
  readonly expiresAt: string | null;
  readonly supportsRefresh: false;
  readonly availableCapabilities: readonly string[];
  readonly lastVerifiedAt: string | null;
  readonly lastError: StructuredError | null;
}

export const isTrustedFireAntApiUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.origin === FIREANT_TRUSTED_API_ORIGIN
    );
  } catch {
    return false;
  }
};

export interface FireAntAuthProviderOptions {
  readonly credentialStore: FireAntCredentialStore;
  readonly fetchImpl?: typeof fetch;
  readonly verifyUrl?: string;
  readonly now?: () => number;
}

export class FireAntAuthProvider {
  private readonly store: FireAntCredentialStore;
  private readonly fetchImpl: typeof fetch;
  private readonly verifyUrl: string;
  private readonly now: () => number;

  private status: FireAntAuthStatus = 'disconnected';
  private lastVerifiedAt: string | null = null;
  private lastError: StructuredError | null = null;

  constructor(options: FireAntAuthProviderOptions) {
    this.store = options.credentialStore;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.verifyUrl = options.verifyUrl ?? FIREANT_DEFAULT_VERIFY_URL;
    this.now = options.now ?? (() => Date.now());
  }

  private isExpired(record: FireAntCredentialRecord): boolean {
    if (!record.expiresAt) {
      return false;
    }
    return Date.parse(record.expiresAt) <= this.now();
  }

  private formatHeader(record: FireAntCredentialRecord): string {
    if (record.scheme === 'Bearer') {
      return `Bearer ${record.token}`;
    }
    return record.token;
  }

  async configure(input: {
    readonly token: string;
    readonly scheme?: FireAntAuthScheme;
    readonly expiresAt?: string | null;
  }): Promise<FireAntAuthStatusSnapshot> {
    const trimmed = input.token.trim();
    if (trimmed.length === 0) {
      this.status = 'authentication_required';
      this.lastError = createStructuredError({
        code: 'FIREANT_EMPTY_TOKEN',
        category: 'VALIDATION_ERROR',
        message: 'Access token must not be empty.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
      return this.getStatusSnapshot();
    }

    const record = fireAntCredentialSchema.parse({
      token: trimmed,
      scheme: input.scheme ?? 'Bearer',
      expiresAt: input.expiresAt ?? null,
      savedAt: new Date(this.now()).toISOString(),
    });

    if (this.isExpired(record)) {
      await this.store.clear();
      this.status = 'expired';
      this.lastError = createStructuredError({
        code: 'FIREANT_TOKEN_EXPIRED',
        category: 'PERMISSION_DENIED',
        message: 'Configured FireAnt access token is already expired.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
      return this.getStatusSnapshot();
    }

    await this.store.set(record);
    this.lastError = null;
    return this.verify();
  }

  async getAuthorizationHeader(targetUrl: string): Promise<string | null> {
    if (!isTrustedFireAntApiUrl(targetUrl)) {
      return null;
    }
    const record = await this.store.get();
    if (!record) {
      return null;
    }
    if (this.isExpired(record)) {
      this.status = 'expired';
      this.lastError = createStructuredError({
        code: 'FIREANT_TOKEN_EXPIRED',
        category: 'PERMISSION_DENIED',
        message: 'FireAnt access token has expired.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
      return null;
    }
    return this.formatHeader(record);
  }

  markAuthenticationRequired(message = 'FireAnt returned HTTP 401.'): void {
    this.status = 'authentication_required';
    this.lastError = createStructuredError({
      code: 'FIREANT_AUTH_REQUIRED',
      category: 'PERMISSION_DENIED',
      message,
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  markPermissionRequired(message = 'FireAnt returned HTTP 403.'): void {
    this.status = 'permission_required';
    this.lastError = createStructuredError({
      code: 'FIREANT_PERMISSION_REQUIRED',
      category: 'PERMISSION_DENIED',
      message,
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  async verify(signal?: AbortSignal): Promise<FireAntAuthStatusSnapshot> {
    const record = await this.store.get();
    if (!record) {
      this.status = 'disconnected';
      return this.getStatusSnapshot();
    }
    if (this.isExpired(record)) {
      this.status = 'expired';
      this.lastError = createStructuredError({
        code: 'FIREANT_TOKEN_EXPIRED',
        category: 'PERMISSION_DENIED',
        message: 'FireAnt access token has expired.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
      return this.getStatusSnapshot();
    }
    if (!isTrustedFireAntApiUrl(this.verifyUrl)) {
      this.status = 'authentication_required';
      this.lastError = createStructuredError({
        code: 'FIREANT_UNTRUSTED_ORIGIN',
        category: 'PERMISSION_DENIED',
        message: 'Refusing to send credentials to an untrusted origin.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: false,
      });
      return this.getStatusSnapshot();
    }

    const nowIso = new Date(this.now()).toISOString();
    try {
      const response = await this.fetchImpl(this.verifyUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Authorization: this.formatHeader(record),
        },
        ...(signal !== undefined ? { signal } : {}),
      });
      this.lastVerifiedAt = nowIso;

      if (response.status >= 300 && response.status < 400) {
        this.status = 'permission_required';
        this.lastError = createStructuredError({
          code: 'FIREANT_REDIRECT_BLOCKED',
          category: 'PERMISSION_DENIED',
          message:
            'Credential forwarding across redirect was blocked for safety.',
          sourceId: FIREANT_SOURCE_ID,
          retryable: false,
        });
        return this.getStatusSnapshot();
      }

      if (response.status === 401) {
        this.markAuthenticationRequired(
          'FireAnt rejected the configured credential (HTTP 401).',
        );
        return this.getStatusSnapshot();
      }

      if (response.status === 403) {
        this.markPermissionRequired(
          'Configured FireAnt credential lacks permission (HTTP 403).',
        );
        return this.getStatusSnapshot();
      }

      if (response.ok) {
        this.status = 'connected';
        this.lastError = null;
        return this.getStatusSnapshot();
      }

      this.status = 'authentication_required';
      this.lastError = createStructuredError({
        code: `FIREANT_VERIFY_HTTP_${response.status}`,
        category: 'SOURCE_UNAVAILABLE',
        message: `FireAnt verification failed with HTTP ${response.status}.`,
        sourceId: FIREANT_SOURCE_ID,
        retryable: response.status >= 500 || response.status === 429,
      });
      return this.getStatusSnapshot();
    } catch (error) {
      this.lastVerifiedAt = nowIso;
      this.status = 'authentication_required';
      this.lastError = createStructuredError({
        code: 'FIREANT_VERIFY_NETWORK_ERROR',
        category: 'NETWORK_ERROR',
        message:
          error instanceof Error
            ? error.message
            : 'Network error during FireAnt verification.',
        sourceId: FIREANT_SOURCE_ID,
        retryable: true,
      });
      return this.getStatusSnapshot();
    }
  }

  async disconnect(): Promise<FireAntAuthStatusSnapshot> {
    await this.store.clear();
    this.status = 'disconnected';
    this.lastVerifiedAt = null;
    this.lastError = null;
    return this.getStatusSnapshot();
  }

  async getStatusSnapshot(): Promise<FireAntAuthStatusSnapshot> {
    const record = await this.store.get();
    if (!record && this.status === 'connected') {
      this.status = 'disconnected';
    } else if (record && this.isExpired(record)) {
      this.status = 'expired';
    }

    const connected = this.status === 'connected' && record !== null;
    const availableCapabilities = connected
      ? ['news', 'community_posts', 'popular_symbols']
      : ['news'];

    return {
      status: this.status,
      connected,
      scheme: record?.scheme ?? null,
      expiresAt: record?.expiresAt ?? null,
      supportsRefresh: false,
      availableCapabilities,
      lastVerifiedAt: this.lastVerifiedAt,
      lastError: this.lastError,
    };
  }
}
