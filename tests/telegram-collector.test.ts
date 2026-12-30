import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TELEGRAM_UPDATES_SCOPE_ID,
  TelegramBotClient,
  TelegramSourceAdapter,
  normalizeTelegramUpdate,
  redactTelegramSecret,
} from '@/collectors/adapters/telegram';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieFinancialRecordRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const FAKE_TOKEN = '123456:ABC-DEF_TEST_TOKEN_SECRET';

let dbSeq = 0;

describe('Phase 9.2 Telegram Official API collector', () => {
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

  it('redacts bot tokens from errors and validates missing / invalid token (401)', async () => {
    expect(
      redactTelegramSecret(
        `Request failed: https://api.telegram.org/bot${FAKE_TOKEN}/getMe`,
        FAKE_TOKEN,
      ),
    ).not.toContain(FAKE_TOKEN);

    const missingClient = new TelegramBotClient({
      tokenProvider: { getToken: async () => null },
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
    });
    await expect(missingClient.getMe()).rejects.toMatchObject({
      code: 'TELEGRAM_NOT_CONFIGURED',
      category: 'PERMISSION_DENIED',
      retryable: false,
    });

    const invalidClient = new TelegramBotClient({
      tokenProvider: { getToken: async () => FAKE_TOKEN },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 401,
            description: `Unauthorized for bot${FAKE_TOKEN}`,
          }),
          { status: 401 },
        ),
    });
    try {
      await invalidClient.getMe();
      expect.fail('Expected 401 error');
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain(FAKE_TOKEN);
      expect(error).toMatchObject({
        code: 'TELEGRAM_INVALID_TOKEN',
        category: 'PERMISSION_DENIED',
        retryable: false,
      });
    }
  });

  it('handles HTTP 429 retry_after and HTTP 409 webhook conflict without calling deleteWebhook', async () => {
    const calledUrls: string[] = [];
    const client429 = new TelegramBotClient({
      tokenProvider: { getToken: async () => FAKE_TOKEN },
      fetchImpl: async (input) => {
        calledUrls.push(String(input));
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: 'Too Many Requests',
            parameters: { retry_after: 12 },
          }),
          { status: 429 },
        );
      },
    });
    await expect(client429.getUpdates()).rejects.toMatchObject({
      code: 'TELEGRAM_RATE_LIMITED',
      category: 'RATE_LIMITED',
      retryable: true,
      context: { retryAfterMs: 12_000 },
    });

    const client409 = new TelegramBotClient({
      tokenProvider: { getToken: async () => FAKE_TOKEN },
      fetchImpl: async (input) => {
        calledUrls.push(String(input));
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 409,
            description: 'Conflict: webhook active',
          }),
          { status: 409 },
        );
      },
    });
    await expect(client409.getUpdates()).rejects.toMatchObject({
      code: 'TELEGRAM_WEBHOOK_CONFLICT',
      retryable: false,
    });
    expect(calledUrls.every((u) => !u.includes('deleteWebhook'))).toBe(true);
  });

  it('normalizes group messages, channel posts, edited messages, replies, and skips private chats', () => {
    const collectedAt = '2026-12-29T05:00:00.000Z';

    const privateRec = normalizeTelegramUpdate(
      {
        update_id: 1,
        message: {
          message_id: 10,
          date: 1798516000,
          chat: { id: 999, type: 'private', title: 'Private' },
          text: 'Should be skipped',
        },
      },
      collectedAt,
    );
    expect(privateRec).toBeNull();

    const channelPost = normalizeTelegramUpdate(
      {
        update_id: 2,
        channel_post: {
          message_id: 50,
          date: 1798516000,
          chat: { id: -1001, type: 'channel', title: 'Kênh Chứng Khoán' },
          text: 'Tin mới kênh',
        },
      },
      collectedAt,
    );
    expect(channelPost?.type).toBe('post');
    expect(channelPost?.containerId).toBe('-1001');
    expect(channelPost?.externalId).toBe('50');

    const editedReply = normalizeTelegramUpdate(
      {
        update_id: 3,
        edited_message: {
          message_id: 51,
          date: 1798516000,
          edit_date: 1798516060,
          chat: { id: -1002, type: 'supergroup', title: 'Nhóm Thảo Luận' },
          text: 'Đã chỉnh sửa',
          reply_to_message: { message_id: 50 },
        },
      },
      collectedAt,
    );
    expect(editedReply?.type).toBe('message');
    expect(editedReply?.parentId).toBe('telegram:message:-1002:50');
    expect(editedReply?.updatedAt).toBe(new Date(1798516060 * 1000).toISOString());
    expect(editedReply?.id).not.toBe(channelPost?.id);
  });

  it('scopes stable IDs by chat, persists edited updates without duplicate, and advances offset safely', async () => {
    const db = new FinancialCollectorDatabase(
      `test-telegram-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T05:00:00.000Z',
    });
    const checkpointRepo = new DexieCheckpointRepository(db);
    const targetRegistry = new AuthorizedSocialTargetRegistry();
    targetRegistry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Channel 1',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });
    targetRegistry.register({
      source: 'telegram',
      containerId: '-1002',
      containerType: 'group',
      displayName: 'Group 2',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry,
      persistence,
      maxBatchSize: 25,
    });

    let batch: Record<string, unknown>[] = [
      {
        update_id: 100,
        channel_post: {
          message_id: 7,
          date: 1798516000,
          chat: { id: -1001, type: 'channel', title: 'Channel 1' },
          text: 'Bản gốc',
        },
      },
      {
        update_id: 101,
        message: {
          message_id: 7,
          date: 1798516005,
          chat: { id: -1002, type: 'group', title: 'Group 2' },
          text: 'Cùng message_id khác chat',
        },
      },
      {
        update_id: 102,
        message: {
          message_id: 9,
          date: 1798516010,
          chat: { id: -9999, type: 'group', title: 'Unauthorized Group' },
          text: 'Không được phép thu thập',
        },
      },
    ];

    const client = new TelegramBotClient({
      tokenProvider: { getToken: async () => FAKE_TOKEN },
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, result: batch }), {
          status: 200,
        }),
    });

    const adapter = new TelegramSourceAdapter({
      client,
      targetRegistry,
      ingestor,
      checkpointRepository: checkpointRepo,
      now: () => Date.parse('2026-12-29T05:00:00.000Z'),
    });

    const firstPoll = await adapter.pollUpdates();
    expect(firstPoll.fetchedUpdates).toBe(3);
    expect(firstPoll.skippedUpdates).toBe(1);
    expect(firstPoll.ingestion.insertedCount).toBe(2);
    expect(firstPoll.checkpointCommitted).toBe(true);
    expect(firstPoll.nextOffset).toBe(103);

    const cp = await checkpointRepo.get('telegram', TELEGRAM_UPDATES_SCOPE_ID);
    expect(cp?.cursor).toBe('103');
    expect(await db.records.count()).toBe(2);
    expect(await db.outbox.count()).toBe(2);

    batch = [
      {
        update_id: 103,
        edited_channel_post: {
          message_id: 7,
          date: 1798516000,
          edit_date: 1798516100,
          chat: { id: -1001, type: 'channel', title: 'Channel 1' },
          text: 'Bản đã chỉnh sửa',
        },
      },
    ];

    const secondPoll = await adapter.pollUpdates();
    expect(secondPoll.ingestion.updatedCount).toBe(1);
    expect(secondPoll.ingestion.insertedCount).toBe(0);
    expect(secondPoll.nextOffset).toBe(104);

    const recordRepo = new DexieFinancialRecordRepository(db);
    expect(await recordRepo.count('telegram')).toBe(2);
  });

  it.each([false, true])('does not advance offset on storage failure or authorization denial (denied=%s)', async (denied) => {
    const db = new FinancialCollectorDatabase(
      `test-telegram-fail-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const checkpointRepo = new DexieCheckpointRepository(db);
    const targetRegistry = new AuthorizedSocialTargetRegistry();
    targetRegistry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Channel 1',
      enabled: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      scopeVerified: true,
      collectionStatus: 'ready',
    });

    const client = new TelegramBotClient({
      tokenProvider: { getToken: async () => FAKE_TOKEN },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                update_id: 200,
                channel_post: {
                  message_id: 1,
                  date: 1798516000,
                  chat: { id: -1001, type: 'channel', title: 'Channel 1' },
                  text: 'Will fail ingestion',
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });

    const failingIngestor = new BoundedSocialEventIngestor({
      targetRegistry: denied ? new AuthorizedSocialTargetRegistry() : targetRegistry,
      persistence: {
        persist: async () => {
          throw new Error('should not be called');
        },
        persistBatch: async () => {
          throw new Error('should not be called');
        },
        persistWithCheckpoint: async () => {
          throw new Error('should not be called');
        },
        lookupPrefetchStatus: async () => {
          throw new Error('should not be called');
        },
        getStatistics: async () => {
          throw new Error('should not be called');
        },
      },
      maxBatchSize: 25,
    });

    const adapter = new TelegramSourceAdapter({
      client,
      targetRegistry,
      ingestor: failingIngestor,
      checkpointRepository: checkpointRepo,
    });

    const res = await adapter.pollUpdates();
    expect(res.checkpointCommitted).toBe(false);
    expect(res.ingestion.failedCount).toBe(denied ? 0 : 1);
    expect(res.ingestion.rejectedCount).toBe(denied ? 1 : 0);
    expect(await checkpointRepo.get('telegram', TELEGRAM_UPDATES_SCOPE_ID)).toBeNull();
  });
});
