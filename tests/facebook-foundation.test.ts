import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FACEBOOK_SOCIAL_CAPABILITIES,
  FacebookDomPostCollector,
  extractFacebookPostIdFromUrl,
  isFacebookUrl,
  normalizeFacebookPost,
} from '@/collectors/adapters/facebook';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieFinancialRecordRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

let dbSeq = 0;

describe('Phase 9.4.1-9.4.2 Facebook post collection foundation', () => {
  const dbs: FinancialCollectorDatabase[] = [];

  afterEach(async () => {
    while (dbs.length > 0) {
      const db = dbs.pop();
      if (db) {
        const name = db.name;
        closeDatabase(db);
        await FinancialCollectorDatabase.delete(name);
      }
    }
  });

  it('validates Facebook URLs and extracts stable post IDs from verified permalink patterns', () => {
    expect(isFacebookUrl('https://www.facebook.com/groups/123/posts/456')).toBe(
      true,
    );
    expect(isFacebookUrl('http://www.facebook.com/groups/123/posts/456')).toBe(
      false,
    );
    expect(isFacebookUrl('https://evil.example/facebook.com')).toBe(false);

    expect(
      extractFacebookPostIdFromUrl(
        'https://www.facebook.com/groups/123456/posts/7890123/',
      ),
    ).toBe('7890123');
    expect(
      extractFacebookPostIdFromUrl(
        'https://www.facebook.com/groups/123456/permalink/7890999/',
      ),
    ).toBe('7890999');
    expect(
      extractFacebookPostIdFromUrl(
        'https://www.facebook.com/somepage/posts/pfbid02AbCdEf123',
      ),
    ).toBe('pfbid02AbCdEf123');
    expect(
      extractFacebookPostIdFromUrl(
        'https://www.facebook.com/permalink.php?story_fbid=555666&id=111',
      ),
    ).toBe('555666');
    expect(
      extractFacebookPostIdFromUrl('https://www.facebook.com/home'),
    ).toBeNull();
  });

  it('rejects missing post/container IDs and normalizes valid group/page fixture posts', () => {
    const missingId = normalizeFacebookPost(
      {
        externalPostId: null,
        containerId: 'group-1',
        containerType: 'group',
        containerName: 'Nhóm Chứng Khoán',
        content: 'Bài không có ID ổn định',
        publishedAt: null,
        updatedAt: null,
        permalink: 'https://www.facebook.com/groups/group-1',
        reactionCount: null,
        commentCount: null,
        shareCount: null,
        externalLinks: [],
        hasMedia: false,
        collectionMethod: 'dom',
      },
      {
        collectedAt: '2026-12-29T08:20:00.000Z',
        selectorProfile: 'fixture-unverified',
      },
    );
    expect(missingId).toBeNull();

    const valid = normalizeFacebookPost(
      {
        externalPostId: null,
        containerId: '123456',
        containerType: 'group',
        containerName: 'Nhóm Chứng Khoán',
        content: 'Cập nhật thị trường MWG.',
        publishedAt: null,
        updatedAt: null,
        permalink: 'https://www.facebook.com/groups/123456/posts/7890123/',
        reactionCount: 15,
        commentCount: 4,
        shareCount: 2,
        externalLinks: ['https://cafef.vn/mwg.chn'],
        hasMedia: false,
        collectionMethod: 'dom',
      },
      {
        collectedAt: '2026-12-29T08:20:00.000Z',
        selectorProfile: 'fixture-unverified',
      },
    );
    expect(valid).not.toBeNull();
    expect(valid?.id).toBe('facebook:post:123456:7890123');
    expect(valid?.externalId).toBe('7890123');
    expect(valid?.publishedAt).toBeNull();
    expect(valid?.metadata['reactionCount']).toBe(15);
    expect(valid?.identityConfidence).toBe('high');
  });

  it('keeps Facebook disabled by default, rejects unauthorized targets, and persists API/DOM idempotently', async () => {
    expect(FACEBOOK_SOCIAL_CAPABILITIES.recordTypes).toEqual(['post']);
    expect(FACEBOOK_SOCIAL_CAPABILITIES.requiresBrowserTabForDom).toBe(true);

    const registry = new AuthorizedSocialTargetRegistry();
    const disabled = registry.register({
      source: 'facebook',
      containerId: '123456',
      containerType: 'group',
      displayName: 'Nhóm Test',
      enabled: false,
      preferredMethod: 'dom',
      permissionStatus: 'authorization_required',
      collectionStatus: 'disabled',
    });

    const collector = new FacebookDomPostCollector({
      targetRegistry: registry,
      readVisiblePosts: async () => {
        throw new Error('should not read when target disabled');
      },
    });
    expect(await collector.collectVisible(disabled)).toEqual([]);

    const db = new FinancialCollectorDatabase(
      `test-fb-foundation-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T08:20:00.000Z',
    });
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      persistence,
    });

    registry.register({
      ...disabled,
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const apiPost = normalizeFacebookPost(
      {
        externalPostId: '7890123',
        containerId: '123456',
        containerType: 'page',
        containerName: 'Page Test',
        content: 'Cùng bài từ API và DOM',
        publishedAt: '2026-12-29T08:00:00.000Z',
        updatedAt: null,
        permalink: 'https://www.facebook.com/groups/123456/posts/7890123/',
        reactionCount: 10,
        commentCount: 2,
        shareCount: 1,
        externalLinks: [],
        hasMedia: false,
        collectionMethod: 'official-api',
      },
      {
        collectedAt: '2026-12-29T08:20:00.000Z',
        selectorProfile: 'official-api',
      },
    )!;

    const first = await ingestor.ingest(
      [apiPost],
      'facebook',
      'official-api',
      '2026-12-29T08:20:00.000Z',
    );
    expect(first.insertedCount).toBe(1);

    registry.register({
      ...disabled,
      enabled: true,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const domPost = normalizeFacebookPost(
      {
        externalPostId: '7890123',
        containerId: '123456',
        containerType: 'page',
        containerName: 'Page Test',
        content: 'Cùng bài từ API và DOM',
        publishedAt: '2026-12-29T08:00:00.000Z',
        updatedAt: null,
        permalink: 'https://www.facebook.com/groups/123456/posts/7890123/',
        reactionCount: 10,
        commentCount: 2,
        shareCount: 1,
        externalLinks: [],
        hasMedia: false,
        collectionMethod: 'dom',
      },
      {
        collectedAt: '2026-12-29T08:21:00.000Z',
        selectorProfile: 'fixture-unverified',
      },
    )!;

    const second = await ingestor.ingest(
      [domPost],
      'facebook',
      'dom',
      '2026-12-29T08:21:00.000Z',
    );
    expect(second.insertedCount).toBe(0);

    const repo = new DexieFinancialRecordRepository(db);
    expect(await repo.count('facebook')).toBe(1);
  });
});
