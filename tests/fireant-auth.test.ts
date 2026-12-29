import { describe, expect, it } from 'vitest';
import {
  FireAntAuthProvider,
  FireAntAuthorizedClient,
  isTrustedFireAntApiUrl,
  type FireAntCredentialRecord,
  type FireAntCredentialStore,
} from '@/collectors/adapters/fireant';
import { SourceRegistry } from '@/collectors/registry';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import { fireAntAuthStatusDataSchema } from '@/infrastructure/messaging';

class MemoryCredentialStore implements FireAntCredentialStore {
  record: FireAntCredentialRecord | null = null;

  async get(): Promise<FireAntCredentialRecord | null> {
    return this.record;
  }

  async set(record: FireAntCredentialRecord): Promise<void> {
    this.record = record;
  }

  async clear(): Promise<void> {
    this.record = null;
  }
}

describe('FireAntAuthProvider & FireAntAuthorizedClient', () => {
  it('allows credentials only for trusted HTTPS restv2.fireant.vn origin', () => {
    expect(
      isTrustedFireAntApiUrl('https://restv2.fireant.vn/posts?limit=1'),
    ).toBe(true);
    expect(
      isTrustedFireAntApiUrl('http://restv2.fireant.vn/posts?limit=1'),
    ).toBe(false);
    expect(isTrustedFireAntApiUrl('https://evil.example.com/posts')).toBe(false);
  });

  it('connects with valid token, never leaks token in snapshot, and disconnects cleanly', async () => {
    const store = new MemoryCredentialStore();
    const provider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: async () => new Response('[]', { status: 200 }),
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });

    const connected = await provider.configure({
      token: 'super-secret-token-123',
      scheme: 'Bearer',
    });

    expect(connected.status).toBe('connected');
    expect(connected.connected).toBe(true);
    expect(connected.supportsRefresh).toBe(false);
    expect(connected.availableCapabilities).toContain('community_posts');
    expect(JSON.stringify(connected)).not.toContain('super-secret-token-123');
    expect(
      await provider.getAuthorizationHeader(
        'https://restv2.fireant.vn/posts?limit=1',
      ),
    ).toBe('Bearer super-secret-token-123');
    expect(
      await provider.getAuthorizationHeader('https://example.com/leak'),
    ).toBeNull();

    const disconnected = await provider.disconnect();
    expect(disconnected.status).toBe('disconnected');
    expect(disconnected.availableCapabilities).toEqual(['news']);
    expect(store.record).toBeNull();
  });

  it('rejects expired tokens and handles HTTP 401/403/302 safely', async () => {
    const store = new MemoryCredentialStore();
    let nextStatus = 401;
    const provider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: async () => new Response('', { status: nextStatus }),
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });

    const expired = await provider.configure({
      token: 'old-token',
      expiresAt: '2026-12-28T09:00:00Z',
    });
    expect(expired.status).toBe('expired');
    expect(store.record).toBeNull();

    nextStatus = 401;
    const authReq = await provider.configure({ token: 'bad-token' });
    expect(authReq.status).toBe('authentication_required');

    nextStatus = 403;
    const permReq = await provider.configure({ token: 'limited-token' });
    expect(permReq.status).toBe('permission_required');

    nextStatus = 302;
    const redirectBlocked = await provider.configure({ token: 'redir-token' });
    expect(redirectBlocked.status).toBe('permission_required');
    expect(redirectBlocked.lastError?.code).toBe('FIREANT_REDIRECT_BLOCKED');
  });

  it('blocks untrusted origins and handles 401/403/429 in FireAntAuthorizedClient', async () => {
    const store = new MemoryCredentialStore();
    let clientStatus = 200;
    const provider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: async () => new Response('[]', { status: 200 }),
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });
    await provider.configure({ token: 'valid-token' });

    const client = new FireAntAuthorizedClient({
      authProvider: provider,
      fetchImpl: async () =>
        new Response('{"ok":true}', {
          status: clientStatus,
          headers: clientStatus === 429 ? { 'Retry-After': '15' } : {},
        }),
    });

    await expect(
      client.requestJson('https://other.example.com/posts'),
    ).rejects.toMatchObject({ code: 'FIREANT_UNTRUSTED_ORIGIN' });

    clientStatus = 429;
    await expect(
      client.requestJson('https://restv2.fireant.vn/posts'),
    ).rejects.toMatchObject({
      code: 'FIREANT_RATE_LIMITED',
      category: 'RATE_LIMITED',
    });

    clientStatus = 401;
    await expect(
      client.requestJson('https://restv2.fireant.vn/posts'),
    ).rejects.toMatchObject({ code: 'FIREANT_AUTH_REQUIRED' });
    expect((await provider.getStatusSnapshot()).status).toBe(
      'authentication_required',
    );
  });

  it('exposes safe auth status via runtime messaging without returning token', async () => {
    const store = new MemoryCredentialStore();
    const provider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: async () => new Response('[]', { status: 200 }),
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });
    const route = createMessageRouter({
      registry: new SourceRegistry(),
      extensionId: 'ext-id',
      fireAntAuth: provider,
    });

    const connectResp = await route(
      {
        type: 'fireant.auth.connect',
        payload: { token: 'private-api-token', scheme: 'Bearer' },
      },
      { id: 'ext-id' },
    );
    expect(connectResp.ok).toBe(true);
    if (connectResp.ok) {
      const parsed = fireAntAuthStatusDataSchema.parse(connectResp.data);
      expect(parsed.connected).toBe(true);
      expect(JSON.stringify(parsed)).not.toContain('private-api-token');
    }

    const disconnectResp = await route(
      { type: 'fireant.auth.disconnect' },
      { id: 'ext-id' },
    );
    expect(disconnectResp.ok).toBe(true);
    expect(store.record).toBeNull();
  });
});
