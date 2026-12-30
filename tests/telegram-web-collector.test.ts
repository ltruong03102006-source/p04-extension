import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TELEGRAM_WEB_A_VERIFIED_SELECTORS,
  TelegramWebBatchBuffer,
  TelegramWebDomCollector,
  isTelegramWebUrl,
  selectLatestTelegramWebItems,
  normalizeTelegramUpdate,
  normalizeTelegramWebItem,
  resolveCanonicalTelegramChatId,
} from '@/collectors/adapters/telegram';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  isTrustedExtensionSender,
  socialDomEventMessageSchema,
} from '@/infrastructure/messaging';
import {
  DexieFinancialRecordRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

let dbSeq = 0;

describe('Phase 9.3 Telegram Web DOM collection infrastructure', () => {
  it('selects the newest visible items first for bounded realtime batches', () => {
    const items = Array.from({ length: 40 }, (_, index) => index + 1);
    expect(selectLatestTelegramWebItems(items)).toEqual(items.slice(-25));
    expect(selectLatestTelegramWebItems(items, 3)).toEqual([38, 39, 40]);
  });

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

  it('allows only HTTPS web.telegram.org URLs', () => {
    expect(isTelegramWebUrl('https://web.telegram.org/a/')).toBe(true);
    expect(isTelegramWebUrl('https://web.telegram.org/k/#-100123')).toBe(true);
    expect(isTelegramWebUrl('http://web.telegram.org/a/')).toBe(false);
    expect(isTelegramWebUrl('https://evil.example/web.telegram.org')).toBe(false);
    expect(isTelegramWebUrl('not-a-url')).toBe(false);
  });

  it('skips records without stable externalId and avoids unverified chat ID assumptions', () => {
    expect(resolveCanonicalTelegramChatId('123456')).toEqual({
      containerId: '123456',
      verifiedMapping: false,
    });
    expect(
      resolveCanonicalTelegramChatId('123456', { '123456': '-100123456' }),
    ).toEqual({
      containerId: '-100123456',
      verifiedMapping: true,
    });

    const missingId = normalizeTelegramWebItem(
      {
        externalId: null,
        webChatId: '123456',
        containerName: 'Test Group',
        chatType: 'group',
        text: 'No stable message id',
        publishedAt: '2026-12-29T05:00:00.000Z',
        updatedAt: null,
        replyToMessageId: null,
        hasMedia: false,
        isEdited: false,
        sourceUrl: 'https://web.telegram.org/a/#123456',
      },
      {
        collectedAt: '2026-12-29T05:01:00.000Z',
        selectorProfile: 'fixture-unverified',
      },
    );
    expect(missingId).toBeNull();
  });

  it('deduplicates Bot API and DOM records when canonical chat ID mapping is verified', async () => {
    const collectedAt = '2026-12-29T05:00:00.000Z';
    const apiRecord = normalizeTelegramUpdate(
      {
        update_id: 1,
        channel_post: {
          message_id: 42,
          date: 1798516000,
          chat: { id: -100123456, type: 'channel', title: 'Kênh Chứng Khoán' },
          text: 'Bản tin từ Bot API và DOM',
        },
      },
      collectedAt,
    )!;

    const domRecord = normalizeTelegramWebItem(
      {
        externalId: '42',
        webChatId: '123456',
        containerName: 'Kênh Chứng Khoán',
        chatType: 'channel',
        text: 'Bản tin từ Bot API và DOM',
        publishedAt: new Date(1798516000 * 1000).toISOString(),
        updatedAt: null,
        replyToMessageId: null,
        hasMedia: false,
        isEdited: false,
        sourceUrl: 'https://web.telegram.org/a/#-100123456',
      },
      {
        collectedAt: '2026-12-29T05:01:00.000Z',
        verifiedChatIdMap: { '123456': '-100123456' },
        selectorProfile: 'fixture-unverified',
      },
    )!;

    expect(domRecord.id).toBe(apiRecord.id);

    const db = new FinancialCollectorDatabase(
      `test-tg-web-dedupe-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => collectedAt,
    });
    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-100123456',
      containerType: 'channel',
      displayName: 'Kênh Chứng Khoán',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      persistence,
    });

    const first = await ingestor.ingest(
      [apiRecord],
      'telegram',
      'official-api',
      collectedAt,
    );
    expect(first.insertedCount).toBe(1);

    registry.register({
      source: 'telegram',
      containerId: '-100123456',
      containerType: 'channel',
      displayName: 'Kênh Chứng Khoán',
      enabled: true,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const second = await ingestor.ingest(
      [domRecord],
      'telegram',
      'dom',
      '2026-12-29T05:01:00.000Z',
    );
    expect(second.insertedCount).toBe(0);

    const repo = new DexieFinancialRecordRepository(db);
    expect(await repo.count('telegram')).toBe(1);
  });

  it('batches mutations, deduplicates, enforces backpressure, and clears stale queue on conversation switch', () => {
    const buffer = new TelegramWebBatchBuffer(2);
    buffer.setActiveContainer('-1001');

    const makeItem = (id: string, containerId = '-1001') =>
      normalizeTelegramWebItem(
        {
          externalId: id,
          webChatId: containerId,
          containerName: 'Channel',
          chatType: 'channel',
          text: `msg ${id}`,
          publishedAt: '2026-12-29T05:00:00.000Z',
          updatedAt: null,
          replyToMessageId: null,
          hasMedia: false,
          isEdited: false,
          sourceUrl: 'https://web.telegram.org/a/',
        },
        {
          collectedAt: '2026-12-29T05:01:00.000Z',
          selectorProfile: 'fixture-unverified',
        },
      )!;

    expect(buffer.enqueue(makeItem('1')).reason).toBe('enqueued');
    expect(buffer.enqueue(makeItem('1')).reason).toBe('duplicate');
    expect(buffer.enqueue(makeItem('2', '-9999')).reason).toBe(
      'conversation_mismatch',
    );
    expect(buffer.enqueue(makeItem('2')).reason).toBe('enqueued');
    expect(buffer.enqueue(makeItem('3')).reason).toBe('queue_full');

    buffer.setActiveContainer('-1002');
    expect(buffer.size()).toBe(0);
    expect(buffer.enqueue(makeItem('10', '-1002')).accepted).toBe(true);

    const message = buffer.flush(
      'https://web.telegram.org/a/#-1002',
      '2026-12-29T05:02:00.000Z',
    );
    expect(message).not.toBeNull();
    expect(socialDomEventMessageSchema.safeParse(message).success).toBe(true);
    expect(message?.payload.containerId).toBe('-1002');
    expect(message?.payload.events).toHaveLength(1);

    buffer.teardown();
    expect(buffer.getActiveContainer()).toBeNull();
    expect(buffer.size()).toBe(0);
  });

  it('rejects untrusted senders and unauthorized targets in TelegramWebDomCollector', async () => {
    expect(
      isTrustedExtensionSender(
        { id: 'other-extension-id', url: 'https://web.telegram.org/a/' },
        'our-extension-id',
      ),
    ).toBe(false);

    const registry = new AuthorizedSocialTargetRegistry();
    const disabledTarget = registry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Channel',
      enabled: false,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'disabled',
    });

    const collector = new TelegramWebDomCollector({
      targetRegistry: registry,
      readVisibleRecords: async () => {
        throw new Error('should not read when target disabled');
      },
    });
    expect(await collector.collectVisible(disabledTarget)).toEqual([]);
  });

  it('persists multiple comments in the same thread without canonicalUrl identity conflict', async () => {
    const db = new FinancialCollectorDatabase(
      `test-tg-web-thread-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T08:08:00.000Z',
    });
    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-1001307184953',
      containerType: 'channel',
      displayName: 'Channel',
      enabled: true,
      preferredMethod: 'dom',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      persistence,
    });

    const comments = ['101', '102', '103'].map(
      (msgId) =>
        normalizeTelegramWebItem(
          {
            externalId: msgId,
            webChatId: '-1001307184953',
            containerName: 'Channel',
            chatType: 'channel',
            isComment: true,
            threadId: '11220770',
            text: `Bình luận ${msgId}`,
            publishedAt: '2026-12-29T08:00:00.000Z',
            updatedAt: null,
            replyToMessageId: null,
            hasMedia: false,
            isEdited: false,
            sourceUrl: `https://web.telegram.org/a/#-1001307184953_11220770?msg=${msgId}`,
          },
          {
            collectedAt: '2026-12-29T08:08:00.000Z',
            selectorProfile: 'web-a-verified',
          },
        )!,
    );

    const result = await ingestor.ingest(
      comments,
      'telegram',
      'dom',
      '2026-12-29T08:08:00.000Z',
    );
    expect(result.insertedCount).toBe(3);
    expect(result.errors).toEqual([]);
    const repo = new DexieFinancialRecordRepository(db);
    expect(await repo.count('telegram')).toBe(3);
  });

  it('exposes live-verified Telegram Web A selectors from real DOM inspection', () => {
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.item).toBe('div.message-list-item');
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.actionMessage).toBe('ActionMessage');
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.messageIdAttribute).toBe(
      'data-message-id',
    );
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.text).toBe(
      'span.message-text-content',
    );
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.time).toBe('span.message-time');
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.views).toBe('span.message-views');
    expect(TELEGRAM_WEB_A_VERIFIED_SELECTORS.commentButton).toBe(
      'div.CommentButton',
    );
  });
});
