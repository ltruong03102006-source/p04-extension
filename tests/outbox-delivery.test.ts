import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectionEventSchema } from '@/core/events';
import { buildMockScenarioRecords } from '@/collectors/adapters/mock';
import {
  deliveryBatchSchema,
  type DataSink,
  type DeliveryBatch,
  type DeliveryResult,
} from '@/delivery/contracts';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieDeliveryStateRepository,
  DexieExportBatchRepository,
  DexieFinancialRecordRepository,
  DexieOutboxRepository,
  FinancialCollectorDatabase,
  PersistenceError,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class FakeFileDownloader implements FileDownloadPort {
  savedFiles: {
    filename: string;
    content: string;
    mimeType: string;
  }[] = [];
  nextOutcome: DownloadExecutionResult = {
    downloadId: 101,
    filename: 'financial-data-collector/test.json',
    state: 'complete',
    errorMessage: null,
  };

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
    readonly mimeType: string;
  }): Promise<DownloadExecutionResult> {
    this.savedFiles.push({
      filename: input.filename,
      content: input.content,
      mimeType: input.mimeType,
    });
    return {
      ...this.nextOutcome,
      filename: input.filename,
    };
  }
}

let outboxDbCounter = 0;

const createHarness = async () => {
  const db = new FinancialCollectorDatabase(
    `test-outbox-db-${(outboxDbCounter += 1)}`,
  );
  await initializeDatabase(db);
  const hashService = new WebCryptoHashService();
  const persistence = new RecordPersistenceService({
    db,
    hashService,
    now: () => '2026-01-15T12:00:00Z',
  });
  const outboxRepo = new DexieOutboxRepository(db);
  const deliveryRepo = new DexieDeliveryStateRepository(db);
  const batchRepo = new DexieExportBatchRepository(db);
  const recordRepo = new DexieFinancialRecordRepository(db);
  const downloader = new FakeFileDownloader();
  const fileSink = new FileExportSink({ downloader, format: 'json' });
  const dispatcher = new DeliveryDispatcher({
    outboxRepository: outboxRepo,
    deliveryStateRepository: deliveryRepo,
    exportBatchRepository: batchRepo,
    recordRepository: recordRepo,
    fileSink,
    downloader,
    now: () => Date.parse('2026-01-15T12:00:00Z'),
  });
  return {
    db,
    persistence,
    outboxRepo,
    deliveryRepo,
    batchRepo,
    recordRepo,
    downloader,
    fileSink,
    dispatcher,
  };
};

describe('Transactional Outbox & File Delivery', () => {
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

  it('creates deterministic outbox events atomically on insert/update and skips unchanged', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );
    expect(await h.outboxRepo.count()).toBe(3);

    const eventsAfterInsert = await h.outboxRepo.list();
    expect(eventsAfterInsert.every((e) => e.eventType === 'record.created')).toBe(
      true,
    );
    expect(
      eventsAfterInsert.every(
        (e) => e.eventId === `evt_v1_${e.recordId}_v${e.recordVersion}`,
      ),
    ).toBe(true);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('duplicate', '2026-01-15T10:05:00Z'),
    );
    expect(await h.outboxRepo.count()).toBe(3);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('updated', '2026-01-15T10:15:00Z'),
    );
    expect(await h.outboxRepo.count()).toBe(5);
    const updatedEvents = (await h.outboxRepo.list()).filter(
      (e) => e.eventType === 'record.updated',
    );
    expect(updatedEvents).toHaveLength(1);
    expect(updatedEvents[0]?.recordVersion).toBe(2);
  });

  it('rolls back records, aliases, versions, and outbox if outbox write fails', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    const spy = vi
      .spyOn(h.db.outbox, 'add')
      .mockRejectedValueOnce(new Error('Simulated outbox failure'));

    await expect(
      h.persistence.persist(
        buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z')[0]!,
      ),
    ).rejects.toThrowError(PersistenceError);

    spy.mockRestore();

    expect(await h.recordRepo.count()).toBe(0);
    expect(await h.db.recordIdentities.count()).toBe(0);
    expect(await h.db.recordVersions.count()).toBe(0);
    expect(await h.outboxRepo.count()).toBe(0);
  });

  it('backfills existing versions idempotently without duplicating events', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );
    await h.db.outbox.clear();
    expect(await h.outboxRepo.count()).toBe(0);

    const first = await h.outboxRepo.backfillFromVersions(2);
    expect(first.scanned).toBe(3);
    expect(first.created).toBe(3);
    expect(first.skipped).toBe(0);

    const second = await h.outboxRepo.backfillFromVersions(2);
    expect(second.scanned).toBe(3);
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(3);
    expect(await h.outboxRepo.count()).toBe(3);
  });

  it('exports valid JSON and JSONL incrementally without re-exporting delivered events', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );

    const jsonExport = await h.dispatcher.exportIncremental({ format: 'json' });
    expect(jsonExport.exportedCount).toBe(3);
    expect(jsonExport.batch?.status).toBe('delivered');
    const parsedBatch = deliveryBatchSchema.parse(
      JSON.parse(h.downloader.savedFiles[0]!.content),
    );
    expect(parsedBatch.recordCount).toBe(3);

    const secondRun = await h.dispatcher.exportIncremental({ format: 'json' });
    expect(secondRun.exportedCount).toBe(0);

    const replayJsonl = await h.dispatcher.replayEvents({ format: 'jsonl' });
    expect(replayJsonl.exportedCount).toBe(3);
    const lines = h.downloader.savedFiles[1]!.content.split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(collectionEventSchema.safeParse(JSON.parse(line)).success).toBe(
        true,
      );
    }

    const snapshot = await h.dispatcher.exportSnapshot({ format: 'json' });
    expect(snapshot.exportedCount).toBe(3);
    const overview = await h.dispatcher.getOverview();
    expect(overview.deliveredCount).toBe(3);
    expect(overview.pendingCount).toBe(0);
  });

  it('keeps independent delivery state per sink and supports partial delivery', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );

    await h.dispatcher.exportIncremental({ format: 'json' });

    const partialBackendSink: DataSink = {
      id: 'backend-api',
      async deliver(batch: DeliveryBatch): Promise<DeliveryResult> {
        const firstId = batch.events[0]!.eventId;
        const rest = batch.events.slice(1).map((e) => e.eventId);
        return {
          sinkId: 'backend-api',
          batchId: batch.batchId,
          status: 'failed',
          acceptedEventIds: [firstId],
          rejectedEventIds: rest,
          retryableFailures: rest.map((eventId) => ({
            eventId,
            error: {
              code: 'BACKEND_503',
              category: 'DELIVERY_ERROR',
              message: 'Temporary failure',
              sourceId: null,
              retryable: true,
              context: {},
            },
          })),
          nonRetryableFailures: [],
          error: null,
        };
      },
    };

    const backendResult = await h.dispatcher.dispatchBatchToSink({
      sink: partialBackendSink,
    });
    expect(backendResult.exportedCount).toBe(1);

    const fileOverview = await h.dispatcher.getOverview('file-export');
    const backendOverview = await h.dispatcher.getOverview('backend-api');
    expect(fileOverview.deliveredCount).toBe(3);
    expect(backendOverview.deliveredCount).toBe(1);
    expect(backendOverview.failedCount).toBe(2);
  });

  it('does not mark events delivered on download failure/cancellation and reconciles in-progress downloads', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    await h.persistence.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );

    h.downloader.nextOutcome = {
      downloadId: 202,
      filename: 'failed.json',
      state: 'cancelled',
      errorMessage: 'User cancelled download',
    };
    const failedExport = await h.dispatcher.exportIncremental({
      format: 'json',
    });
    expect(failedExport.batch?.status).toBe('failed');
    expect((await h.dispatcher.getOverview()).deliveredCount).toBe(0);
    expect((await h.dispatcher.getOverview()).failedCount).toBe(3);

    h.downloader.nextOutcome = {
      downloadId: 303,
      filename: 'pending.json',
      state: 'in_progress',
      errorMessage: null,
    };
    const pendingExport = await h.dispatcher.exportIncremental({
      format: 'json',
      onlyFailed: true,
    });
    expect(pendingExport.batch?.status).toBe('processing');
    expect((await h.dispatcher.getOverview()).processingCount).toBe(3);

    await h.dispatcher.reconcileDownloadState(303, 'complete');
    expect((await h.dispatcher.getOverview()).deliveredCount).toBe(3);
    expect((await h.dispatcher.getOverview()).processingCount).toBe(0);
  });
});
