import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TelegramBotClient,
  TelegramSourceAdapter,
} from '@/collectors/adapters/telegram';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { TelegramSessionTokenStore } from '@/infrastructure/auth';
import { createTelegramMessageHandler } from '@/infrastructure/browser/telegram-handlers';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieFinancialRecordRepository,
  DexieSettingsRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class MemoryTokenStore extends TelegramSessionTokenStore {
  private token: string | null = null;

  override async getToken(): Promise<string | null> {
    return this.token;
  }

  override async setToken(token: string): Promise<void> {
    this.token = token.trim() || null;
  }

  override async clearToken(): Promise<void> {
    this.token = null;
  }

  override async hasToken(): Promise<boolean> {
    return this.token !== null;
  }
}

const TEST_EXT_ID = 'test-ext-id';
const TRUSTED_SENDER = { id: TEST_EXT_ID, url: `chrome-extension://${TEST_EXT_ID}/sidepanel.html` };
const SECRET_TOKEN = '999999:SECRET_TELEGRAM_TOKEN';

let dbSeq = 0;

describe('Phase 9.3.1 Telegram configuration & monitoring runtime handlers', () => {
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

  const setup = async (fetchImpl: typeof fetch) => {
    const db = new FinancialCollectorDatabase(`test-tg-ui-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);

    const tokenStore = new MemoryTokenStore();
    const targetRegistry = new AuthorizedSocialTargetRegistry();
    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T07:05:00.000Z',
    });
    const recordRepo = new DexieFinancialRecordRepository(db);
    const settingsRepo = new DexieSettingsRepository(db);
    const checkpointRepo = new DexieCheckpointRepository(db);
    const client = new TelegramBotClient({
      tokenProvider: tokenStore,
      fetchImpl,
    });
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry,
      persistence,
    });
    const adapter = new TelegramSourceAdapter({
      client,
      targetRegistry,
      ingestor,
      checkpointRepository: checkpointRepo,
    });
    const handler = createTelegramMessageHandler({
      extensionId: TEST_EXT_ID,
      tokenStore,
      client,
      adapter,
      targetRegistry,
      settingsRepository: settingsRepo,
      recordRepository: recordRepo,
      ensureDatabaseReady: () => initializeDatabase(db),
      now: () => Date.parse('2026-12-29T07:05:00.000Z'),
    });
    return { handler, recordRepo, persistence, targetRegistry };
  };

  it('rejects untrusted senders and never leaks raw tokens in status payload', async () => {
    const { handler } = await setup(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          result: { id: 1, is_bot: true, first_name: 'FDC Bot', username: 'fdc_bot' },
        }),
        { status: 200 },
      ),
    );

    const untrusted = await handler(
      { type: 'telegram.get_status' },
      { id: 'evil-ext', url: 'https://evil.example' },
    );
    expect(untrusted).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED_SENDER' },
    });

    const saved = await handler(
      { type: 'telegram.save_token', payload: { token: SECRET_TOKEN } },
      TRUSTED_SENDER,
    );
    expect(JSON.stringify(saved)).not.toContain(SECRET_TOKEN);
    expect(saved).toMatchObject({
      ok: true,
      data: { hasToken: true },
    });

    const tested = await handler(
      { type: 'telegram.test_connection' },
      TRUSTED_SENDER,
    );
    expect(tested).toMatchObject({
      ok: true,
      data: {
        connected: true,
        apiConnectionState: 'connected',
        botName: 'FDC Bot',
        botUsername: 'fdc_bot',
      },
    });
    expect(JSON.stringify(tested)).not.toContain(SECRET_TOKEN);

    const removed = await handler(
      { type: 'telegram.remove_token' },
      TRUSTED_SENDER,
    );
    expect(removed).toMatchObject({
      ok: true,
      data: { hasToken: false, apiConnectionState: 'not_configured' },
    });
  });

  it('persists method preference, target config, and keeps collected records when removing targets', async () => {
    const { handler, persistence, recordRepo } = await setup(async () =>
      new Response(JSON.stringify({ ok: false, error_code: 401 }), { status: 401 }),
    );

    await handler(
      { type: 'telegram.set_enabled', payload: { enabled: true } },
      TRUSTED_SENDER,
    );
    await handler(
      { type: 'telegram.set_method', payload: { methodPreference: 'dom' } },
      TRUSTED_SENDER,
    );
    const added = await handler(
      {
        type: 'telegram.upsert_target',
        payload: {
          containerId: '-100123456',
          containerType: 'channel',
          displayName: 'Kênh Chứng Khoán',
          enabled: false,
          preferredMethod: 'dom',
        },
      },
      TRUSTED_SENDER,
    );
    expect(added).toMatchObject({
      ok: true,
      data: {
        enabled: true,
        methodPreference: 'dom',
        targets: [
          {
            containerId: '-100123456',
            permissionStatus: 'authorization_required',
          },
        ],
      },
    });

    await persistence.persist({
      sourceId: 'telegram',
      externalId: '50',
      identityScope: '-100123456',
      type: 'post',
      title: 'Kênh Chứng Khoán',
      content: 'Tin thật trong DB',
      canonicalUrl: null,
      author: null,
      parentId: null,
      publishedAt: '2026-12-29T07:00:00.000Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-12-29T07:01:00.000Z',
      metadata: {},
    });

    const removed = await handler(
      { type: 'telegram.remove_target', payload: { containerId: '-100123456' } },
      TRUSTED_SENDER,
    );
    expect(removed).toMatchObject({
      ok: true,
      data: {
        recordCount: 1,
        postCount: 1,
        messageCount: 0,
      },
    });
    expect(await recordRepo.count('telegram')).toBe(1);
  });
});
