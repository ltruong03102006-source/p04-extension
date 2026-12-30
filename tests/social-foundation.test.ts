import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
  selectSocialCollectionMethod,
  type SocialSourceCapabilities,
} from '@/collectors/social';
import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  contentTypeSchema,
  resolveSocialIdentityConfidence,
  socialRecordSchema,
  type SocialRecord,
} from '@/core/contracts';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE,
  socialDomEventMessageSchema,
} from '@/infrastructure/messaging';
import {
  DexieDeliveryStateRepository,
  DexieExportBatchRepository,
  DexieFinancialRecordRepository,
  DexieOutboxRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class MemoryDownloader implements FileDownloadPort {
  lastContent = '';

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
  }): Promise<DownloadExecutionResult> {
    this.lastContent = input.content;
    return {
      downloadId: 951,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

const makeSocialEvent = (
  overrides: Partial<SocialRecord> = {},
): SocialRecord =>
  socialRecordSchema.parse({
    id: 'telegram:post:-1001234567890:101',
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: 'telegram',
    type: 'post',
    externalId: '101',
    containerId: '-1001234567890',
    containerName: 'Kênh Tài Chính',
    content: 'Cập nhật thị trường phiên sáng.',
    parentId: null,
    rootId: '101',
    publishedAt: '2026-12-29T04:00:00.000Z',
    updatedAt: null,
    collectedAt: '2026-12-29T04:01:00.000Z',
    sourceUrl: 'https://t.me/sample_channel/101',
    collectionMethod: 'official-api',
    identityConfidence: 'high',
    metadata: { testFixture: true },
    ...overrides,
  });

const TG_CAPABILITIES: SocialSourceCapabilities = {
  source: 'telegram',
  methods: ['official-api', 'dom'],
  modes: ['polling', 'event-driven', 'hybrid'],
  recordTypes: ['post', 'comment', 'message'],
  requiresUserAuth: false,
  requiresBrowserTabForDom: true,
};

let dbSeq = 0;

describe('Phase 9.0-9.1 hybrid social collection foundation', () => {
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

  it('keeps existing content types compatible and adds message type', () => {
    expect(contentTypeSchema.parse('news')).toBe('news');
    expect(contentTypeSchema.parse('post')).toBe('post');
    expect(contentTypeSchema.parse('comment')).toBe('comment');
    expect(contentTypeSchema.parse('message')).toBe('message');
    expect(contentTypeSchema.parse('market_data')).toBe('market_data');
  });

  it('computes deterministic stable keys and flags missing externalId as low confidence', () => {
    const apiPost = makeSocialEvent({ collectionMethod: 'official-api' });
    const domPost = makeSocialEvent({ collectionMethod: 'dom' });
    expect(buildSocialStableKey(apiPost)).toBe(buildSocialStableKey(domPost));
    expect(resolveSocialIdentityConfidence(apiPost)).toBe('high');

    const noId = makeSocialEvent({ externalId: null });
    expect(resolveSocialIdentityConfidence(noId)).toBe('low');
    expect(buildSocialStableKey(noId)).toContain(':url:');
  });

  it('defaults social targets to disabled and refuses access-restricted bypass fallback', () => {
    const registry = new AuthorizedSocialTargetRegistry();
    const target = registry.register({
      source: 'facebook',
      containerId: 'page-123',
      containerType: 'page',
      displayName: 'Page Mẫu',
      enabled: false,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'disabled',
    });
    expect(target.enabled).toBe(false);
    expect(
      selectSocialCollectionMethod(TG_CAPABILITIES, target).method,
    ).toBeNull();

    const restricted = registry.register({
      ...target,
      enabled: true,
      permissionStatus: 'access_restricted',
    });
    expect(selectSocialCollectionMethod(TG_CAPABILITIES, restricted)).toEqual({
      method: null,
      reason: 'access_restricted',
    });

    const authorizedApi = registry.register({
      ...target,
      source: 'telegram',
      containerId: '-1001234567890',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });
    expect(
      selectSocialCollectionMethod(TG_CAPABILITIES, authorizedApi).method,
    ).toBe('official-api');
  });

  it('validates content script message payloads and enforces bounded event size', () => {
    const valid = socialDomEventMessageSchema.safeParse({
      type: 'social.dom_events',
      payload: {
        source: 'telegram',
        containerId: '-1001234567890',
        pageUrl: 'https://t.me/s/sample_channel',
        capturedAt: '2026-12-29T04:01:00.000Z',
        events: [makeSocialEvent({ collectionMethod: 'dom' })],
      },
    });
    expect(valid.success).toBe(true);

    const tooMany = socialDomEventMessageSchema.safeParse({
      type: 'social.dom_events',
      payload: {
        source: 'telegram',
        containerId: '-1001234567890',
        pageUrl: 'https://t.me/s/sample_channel',
        capturedAt: '2026-12-29T04:01:00.000Z',
        events: Array.from(
          { length: SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE + 1 },
          (_, idx) => makeSocialEvent({ externalId: String(idx), collectionMethod: 'dom' }),
        ),
      },
    });
    expect(tooMany.success).toBe(false);
  });

  it('deduplicates API and DOM records with identical identity, ingests comments/messages, and exports cleanly', async () => {
    const db = new FinancialCollectorDatabase(
      `test-social-foundation-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T04:01:00.000Z',
    });

    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-1001234567890',
      containerType: 'channel',
      displayName: 'Kênh Tài Chính',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });
    registry.register({
      source: 'zalo',
      containerId: 'grp-9',
      containerType: 'group',
      displayName: 'Nhóm Zalo',
      enabled: true,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      persistence,
      maxBatchSize: 10,
    });

    const postApi = makeSocialEvent({ collectionMethod: 'official-api' });
    const first = await ingestor.ingest(
      [postApi],
      'telegram',
      'official-api',
      '2026-12-29T04:01:00.000Z',
    );
    expect(first.insertedCount).toBe(1);

    registry.register({
      source: 'telegram',
      containerId: '-1001234567890',
      containerType: 'channel',
      displayName: 'Kênh Tài Chính',
      enabled: true,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });
    const postDomSameContent = makeSocialEvent({
      collectionMethod: 'dom',
      sourceUrl: 'https://web.telegram.org/a/#-1001234567890?msg=101',
      metadata: { domBodyVersion:2,domListKey: '-1001234567890_-1_thread', domElementId: 'message-101' },
    });
    const second = await ingestor.ingest(
      [postDomSameContent],
      'telegram',
      'dom',
      '2026-12-29T04:02:00.000Z',
    );
    expect(second.insertedCount).toBe(0);

    const commentEvent = makeSocialEvent({
      id: 'telegram:comment:-1001234567890:201',
      sourceUrl: 'https://web.telegram.org/a/#-1001234567890?msg=201',
      metadata: { domBodyVersion:2,domListKey: '-1001234567890_-1_thread', domElementId: 'message-201' },
      type: 'comment',
      externalId: '201',
      parentId: 'telegram:post:-1001234567890:101',
      rootId: '101',
      content: 'Bình luận mới trên bài đăng đã tồn tại.',
      collectionMethod: 'dom',
    });
    const third = await ingestor.ingest(
      [commentEvent],
      'telegram',
      'dom',
      '2026-12-29T04:03:00.000Z',
    );
    expect(third.insertedCount).toBe(1);

    const messageEvent = makeSocialEvent({
      id: 'zalo:message:grp-9:301',
      source: 'zalo',
      type: 'message',
      externalId: '301',
      containerId: 'grp-9',
      containerName: 'Nhóm Zalo',
      parentId: null,
      rootId: '301',
      sourceUrl: null,
      content: 'Tin nhắn mới từ nhóm.',
      collectionMethod: 'dom',
    });
    const fourth = await ingestor.ingest(
      [messageEvent],
      'zalo',
      'dom',
      '2026-12-29T04:04:00.000Z',
    );
    expect(fourth.insertedCount).toBe(1);
    expect(fourth.rejectedCount).toBe(0);

    const mismatchedScope = makeSocialEvent({
      id: 'telegram:post:other:401',
      externalId: '401',
      containerId: 'other',
      collectionMethod: 'dom',
    });
    const scopeRejected = await ingestor.ingest(
      [mismatchedScope],
      'telegram',
      'dom',
      '2026-12-29T04:05:00.000Z',
      '-1001234567890',
    );
    expect(scopeRejected.insertedCount).toBe(0);
    expect(scopeRejected.rejectedCount).toBe(1);

    const recordRepo = new DexieFinancialRecordRepository(db);
    expect(await recordRepo.count('telegram')).toBe(2);
    expect(await recordRepo.count('zalo')).toBe(1);

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => Date.parse('2026-12-29T04:05:00.000Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: 'telegram' },
    });
    expect(exported.exportedCount).toBeGreaterThanOrEqual(2);
    expect(downloader.lastContent).toContain('"containerId":"-1001234567890"');
  });
});
