import { describe, expect, it } from 'vitest';
import {
  IdentityPolicyError,
  computeContentHash,
  generateRecordId,
  normalizeCanonicalUrl,
  resolveRecordIdentity,
  serializeIdentityInput,
} from '@/core/identity';
import { WebCryptoHashService } from '@/infrastructure/crypto';

const hashService = new WebCryptoHashService();

describe('Canonical URL normalization', () => {
  it('strips tracking parameters and default ports while keeping identity params', () => {
    expect(
      normalizeCanonicalUrl(
        'https://EXAMPLE.com:443/News/123?utm_source=fb&utm_medium=social&id=42&fbclid=abc#section',
      ),
    ).toBe('https://example.com/News/123?id=42');

    expect(normalizeCanonicalUrl('http://example.com:80/news/123/')).toBe(
      'http://example.com/news/123/',
    );
  });

  it('preserves scheme, path case, trailing slash, and optional fragment', () => {
    const httpUrl = normalizeCanonicalUrl('http://example.com/Path/');
    const httpsUrl = normalizeCanonicalUrl('https://example.com/Path/');
    expect(httpUrl).not.toBe(httpsUrl);
    expect(httpUrl).toBe('http://example.com/Path/');
    expect(
      normalizeCanonicalUrl('https://example.com/app#/posts/123', {
        preserveFragment: true,
      }),
    ).toBe('https://example.com/app#/posts/123');
  });

  it('resolves relative URLs with baseUrl and rejects invalid URLs', () => {
    expect(
      normalizeCanonicalUrl('/news/99?utm_campaign=x', {
        baseUrl: 'https://example.com/market/',
      }),
    ).toBe('https://example.com/news/99');

    expect(() => normalizeCanonicalUrl('javascript:alert(1)')).toThrowError(
      IdentityPolicyError,
    );
    expect(() => normalizeCanonicalUrl('not-a-url')).toThrowError(
      IdentityPolicyError,
    );
  });
});

describe('Deterministic identity engine', () => {
  it('generates identical IDs across repeated calls and distinguishes source/type/scope', async () => {
    const base = {
      sourceId: 'mock',
      contentType: 'news' as const,
      identityScope: null,
      identityKind: 'external-id' as const,
      identityValue: 'article-100',
    };

    const id1 = await generateRecordId(base, hashService);
    const id2 = await generateRecordId(base, hashService);
    expect(id1).toBe(id2);
    expect(id1.startsWith('fin_v1_')).toBe(true);

    const differentSource = await generateRecordId(
      { ...base, sourceId: 'other' },
      hashService,
    );
    const differentType = await generateRecordId(
      { ...base, contentType: 'post' },
      hashService,
    );
    const differentScope = await generateRecordId(
      { ...base, identityScope: 'community-a' },
      hashService,
    );

    expect(differentSource).not.toBe(id1);
    expect(differentType).not.toBe(id1);
    expect(differentScope).not.toBe(id1);
  });

  it('avoids delimiter collision via canonical JSON serialization', () => {
    const left = serializeIdentityInput({
      sourceId: 'mock',
      contentType: 'news',
      identityScope: 'a:b',
      identityKind: 'external-id',
      identityValue: 'c',
    });
    const right = serializeIdentityInput({
      sourceId: 'mock',
      contentType: 'news',
      identityScope: 'a',
      identityKind: 'external-id',
      identityValue: 'b:c',
    });
    expect(left).not.toBe(right);
  });

  it('applies priority externalId > canonicalUrl > sourceStableKey and rejects missing identity', async () => {
    const withExternal = await resolveRecordIdentity(
      {
        sourceId: 'mock',
        contentType: 'news',
        identityScope: null,
        externalId: 'ext-1',
        canonicalUrl: 'https://example.com/news/1',
        sourceStableKey: 'stable-1',
      },
      hashService,
    );
    expect(withExternal.primaryIdentity.identityKind).toBe('external-id');
    expect(withExternal.aliases).toHaveLength(3);

    const withUrlOnly = await resolveRecordIdentity(
      {
        sourceId: 'mock',
        contentType: 'news',
        identityScope: null,
        externalId: null,
        canonicalUrl: 'https://example.com/news/1?utm_source=x',
      },
      hashService,
    );
    expect(withUrlOnly.primaryIdentity.identityKind).toBe('canonical-url');
    expect(withUrlOnly.primaryIdentity.identityValue).toBe(
      'https://example.com/news/1',
    );

    const withStableOnly = await resolveRecordIdentity(
      {
        sourceId: 'mock',
        contentType: 'comment',
        identityScope: 'post-1',
        externalId: null,
        canonicalUrl: null,
        sourceStableKey: 'fallback-key-1',
      },
      hashService,
    );
    expect(withStableOnly.primaryIdentity.identityKind).toBe(
      'source-stable-key',
    );

    await expect(
      resolveRecordIdentity(
        {
          sourceId: 'mock',
          contentType: 'news',
          identityScope: null,
          externalId: null,
          canonicalUrl: null,
        },
        hashService,
      ),
    ).rejects.toThrowError(IdentityPolicyError);
  });
});

describe('Content hash engine', () => {
  it('produces identical hash regardless of nested key order and handles Vietnamese Unicode', async () => {
    const hashA = await computeContentHash(
      {
        type: 'news',
        title: 'Bản tin thị trường chứng khoán',
        content: 'Nội dung mẫu kiểm thử SHA-256.',
        author: {
          externalId: 'u1',
          displayName: 'Tác giả',
          profileUrl: 'https://example.com/u1',
        },
        publishedAt: '2026-01-15T08:00:00Z',
        parentId: null,
        stableContentMetadata: {
          b: 2,
          a: { y: true, x: 'ok' },
        },
      },
      hashService,
    );

    const hashB = await computeContentHash(
      {
        type: 'news',
        title: 'Bản tin thị trường chứng khoán',
        content: 'Nội dung mẫu kiểm thử SHA-256.',
        author: {
          externalId: 'u1',
          displayName: 'Tác giả',
          profileUrl: 'https://example.com/u1',
        },
        publishedAt: '2026-01-15T08:00:00Z',
        parentId: null,
        stableContentMetadata: {
          a: { x: 'ok', y: true },
          b: 2,
        },
      },
      hashService,
    );

    expect(hashA).toBe(hashB);
    expect(hashA.startsWith('ch_v1_')).toBe(true);

    const changedTitle = await computeContentHash(
      {
        type: 'news',
        title: 'Bản tin thị trường (đã sửa)',
        content: 'Nội dung mẫu kiểm thử SHA-256.',
        author: {
          externalId: 'u1',
          displayName: 'Tác giả',
          profileUrl: 'https://example.com/u1',
        },
        publishedAt: '2026-01-15T08:00:00Z',
        parentId: null,
        stableContentMetadata: {
          a: { x: 'ok', y: true },
          b: 2,
        },
      },
      hashService,
    );
    expect(changedTitle).not.toBe(hashA);
  });
});
