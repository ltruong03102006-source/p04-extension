import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor } from '@/collectors/social';
import { buildSocialStableKey, socialRecordSchema } from '@/core/contracts';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import { FileExportSink, type FileDownloadPort } from '@/delivery/sinks';
import { WebCryptoHashService } from '@/infrastructure/crypto';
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

const collectedAt = '2026-12-30T06:30:00.000Z';
const peerId = '-100123456';
const dbs: FinancialCollectorDatabase[] = [];
let sequence = 0;

afterEach(async () => {
  for (const db of dbs.splice(0)) {
    closeDatabase(db);
    await FinancialCollectorDatabase.delete(db.name);
  }
});

describe('Phase 8 integrated Telegram delivery regression', () => {
  it('deduplicates one verified message across runtimes and exports one committed event', async () => {
    const db = new FinancialCollectorDatabase(`phase8-integration-${++sequence}`);
    await initializeDatabase(db);
    dbs.push(db);

    const targetRegistry = new AuthorizedSocialTargetRegistry();
    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => collectedAt,
    });
    const ingestor = new BoundedSocialEventIngestor({ targetRegistry, persistence });
    const runtimes = ['official-api', 'dom', 'public-preview'] as const;
    const outcomes = [];

    for (const method of runtimes) {
      targetRegistry.register({
        source: 'telegram',
        containerId: peerId,
        containerType: 'channel',
        displayName: 'Synthetic authorized channel',
        enabled: true,
        scopeVerified: true,
        preferredMethod: method,
        permissionStatus: 'authorized',
        collectionStatus: 'ready',
      });
      const identity = {
        source: 'telegram' as const,
        type: 'message' as const,
        containerId: peerId,
        externalId: '42',
      };
      const record = socialRecordSchema.parse({
        ...identity,
        id: buildSocialStableKey(identity),
        schemaVersion: 1,
        containerName: 'Synthetic authorized channel',
        content: 'Synthetic market message',
        parentId: null,
        rootId: '42',
        publishedAt: collectedAt,
        updatedAt: null,
        collectedAt,
        sourceUrl: null,
        collectionMethod: method,
        identityConfidence: 'high',
        metadata: { hasMedia: false },
      });
      outcomes.push(await ingestor.ingest([record], 'telegram', method, collectedAt, peerId));
    }

    expect(outcomes.map((result) => result.insertedCount)).toEqual([1, 0, 0]);
    expect(outcomes.map((result) => result.unchangedCount)).toEqual([0, 1, 1]);
    expect(await db.records.count()).toBe(1);
    expect(await db.recordVersions.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);

    const files: string[] = [];
    const downloader: FileDownloadPort = {
      saveFile: async (input) => {
        files.push(input.content);
        return { downloadId: files.length, filename: input.filename, state: 'complete', errorMessage: null };
      },
    };
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: new DexieFinancialRecordRepository(db),
      fileSink: new FileExportSink({ downloader }),
      downloader,
      excludeMock: true,
      now: () => Date.parse(collectedAt),
    });

    const snapshot = await dispatcher.exportSnapshot({ format: 'json' });
    const incremental = await dispatcher.exportIncremental({ format: 'json' });
    expect(snapshot.exportedCount).toBe(1);
    expect(incremental.exportedCount).toBe(1);
    expect(JSON.parse(files[0] ?? '{}').records).toHaveLength(1);
    expect(JSON.parse(files[1] ?? '{}').events).toHaveLength(1);
    expect(await dispatcher.getOverview()).toMatchObject({
      totalRecords: 1,
      totalEvents: 1,
      deliveredCount: 1,
      pendingCount: 0,
    });
  });
});
