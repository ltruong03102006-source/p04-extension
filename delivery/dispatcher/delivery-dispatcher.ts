import type { ContentType, FinancialRecord } from '@/core/contracts';
import { createStructuredError, type StructuredError } from '@/core/errors';
import {
  toCollectionEvent,
  toRecordSnapshot,
  type DexieDeliveryStateRepository,
  type DexieExportBatchRepository,
  type DexieFinancialRecordRepository,
  type DexieOutboxRepository,
  type ExportBatchEntity,
} from '@/persistence';
import {
  DELIVERY_BATCH_SCHEMA_VERSION,
  type DataSink,
  type DeliveryBatch,
  type DeliveryResult,
} from '../contracts';
import {
  buildExportFilename,
  formatEventsAsJson,
  formatEventsAsJsonl,
  formatSnapshotAsJson,
  formatSnapshotAsJsonl,
  type ExportFormat,
  type ExportMode,
} from '../formatter';
import {
  FILE_EXPORT_SINK_ID,
  FileExportSink,
  type FileDownloadPort,
} from '../sinks';

export interface ExportFilter {
  readonly sourceId?: string;
  readonly contentType?: ContentType;
  readonly fromDate?: string;
  readonly toDate?: string;
}

export interface DeliveryOverview {
  readonly sinkId: string;
  readonly totalRecords: number;
  readonly totalEvents: number;
  readonly pendingCount: number;
  readonly processingCount: number;
  readonly deliveredCount: number;
  readonly failedCount: number;
  readonly lastExportAt: string | null;
  readonly recentBatches: readonly ExportBatchEntity[];
}

export interface ExportOperationResult {
  readonly batch: ExportBatchEntity | null;
  readonly exportedCount: number;
  readonly result: DeliveryResult | null;
  readonly error: StructuredError | null;
}

export interface DeliveryDispatcherDependencies {
  readonly outboxRepository: DexieOutboxRepository;
  readonly deliveryStateRepository: DexieDeliveryStateRepository;
  readonly exportBatchRepository: DexieExportBatchRepository;
  readonly recordRepository: DexieFinancialRecordRepository;
  readonly fileSink: FileExportSink;
  readonly downloader: FileDownloadPort;
  readonly defaultBatchSize?: number;
  readonly leaseDurationMs?: number;
  readonly now?: () => number;
  readonly createBatchId?: () => string;
}

let batchCounter = 0;

export class DeliveryDispatcher {
  private readonly defaultBatchSize: number;
  private readonly leaseDurationMs: number;
  private readonly now: () => number;
  private readonly createBatchId: () => string;

  constructor(private readonly deps: DeliveryDispatcherDependencies) {
    this.defaultBatchSize = deps.defaultBatchSize ?? 100;
    this.leaseDurationMs = deps.leaseDurationMs ?? 60_000;
    this.now = deps.now ?? (() => Date.now());
    this.createBatchId =
      deps.createBatchId ?? (() => `batch_${this.now()}_${(batchCounter += 1)}`);
  }

  async recoverInterrupted(
    sinkId: string = FILE_EXPORT_SINK_ID,
  ): Promise<number> {
    const nowIso = new Date(this.now()).toISOString();
    return this.deps.deliveryStateRepository.recoverInterrupted(sinkId, nowIso);
  }

  async dispatchBatchToSink(input: {
    readonly sink: DataSink;
    readonly batchSize?: number;
    readonly filter?: ExportFilter;
    readonly onlyFailed?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<ExportOperationResult> {
    const nowIso = new Date(this.now()).toISOString();
    const batchSize = Math.min(
      500,
      Math.max(1, input.batchSize ?? this.defaultBatchSize),
    );
    await this.deps.deliveryStateRepository.recoverInterrupted(
      input.sink.id,
      nowIso,
    );

    const existingStates = await this.deps.deliveryStateRepository.listBySink(
      input.sink.id,
    );
    const deliveredSet = new Set<string>();
    const failedSet = new Set<string>();
    for (const row of existingStates) {
      if (row.status === 'delivered') {
        deliveredSet.add(row.eventId);
      } else if (row.status === 'failed') {
        failedSet.add(row.eventId);
      }
    }

    const candidates = await this.deps.outboxRepository.list({
      ...(input.filter?.sourceId !== undefined
        ? { sourceId: input.filter.sourceId }
        : {}),
      ...(input.filter?.contentType !== undefined
        ? { contentType: input.filter.contentType }
        : {}),
      ...(input.filter?.fromDate !== undefined
        ? { fromDate: input.filter.fromDate }
        : {}),
      ...(input.filter?.toDate !== undefined
        ? { toDate: input.filter.toDate }
        : {}),
      limit: batchSize,
    });

    const eligible = candidates.filter((event) => {
      if (deliveredSet.has(event.eventId)) {
        return false;
      }
      if (input.onlyFailed) {
        return failedSet.has(event.eventId);
      }
      return true;
    });

    if (eligible.length === 0) {
      return {
        batch: null,
        exportedCount: 0,
        result: null,
        error: null,
      };
    }

    const batchId = this.createBatchId();
    const claimedIds = await this.deps.deliveryStateRepository.claimEvents({
      eventIds: eligible.map((event) => event.eventId),
      sinkId: input.sink.id,
      batchId,
      ownerId: batchId,
      nowIso,
      leaseDurationMs: this.leaseDurationMs,
    });

    if (claimedIds.length === 0) {
      return {
        batch: null,
        exportedCount: 0,
        result: null,
        error: null,
      };
    }

    const claimedSet = new Set(claimedIds);
    const claimedEvents = eligible
      .filter((event) => claimedSet.has(event.eventId))
      .map(toCollectionEvent);

    const batch: DeliveryBatch = {
      schemaVersion: DELIVERY_BATCH_SCHEMA_VERSION,
      batchId,
      createdAt: nowIso,
      recordCount: claimedEvents.length,
      events: claimedEvents,
    };

    const result = await input.sink.deliver(
      batch,
      input.signal !== undefined ? { signal: input.signal } : undefined,
    );

    const finishedIso = new Date(this.now()).toISOString();
    await this.applyDeliveryResult(result, input.sink.id, finishedIso);

    return {
      batch: null,
      exportedCount: result.acceptedEventIds.length,
      result,
      error: result.error,
    };
  }

  private async applyDeliveryResult(
    result: DeliveryResult,
    sinkId: string,
    finishedIso: string,
  ): Promise<void> {
    if (result.acceptedEventIds.length > 0) {
      await this.deps.deliveryStateRepository.markStatus({
        eventIds: result.acceptedEventIds,
        sinkId,
        status: 'delivered',
        batchId: result.batchId,
        nowIso: finishedIso,
        lastError: null,
      });
    }

    const retryableIds = result.retryableFailures.map((f) => f.eventId);
    if (retryableIds.length > 0) {
      await this.deps.deliveryStateRepository.markStatus({
        eventIds: retryableIds,
        sinkId,
        status: 'failed',
        batchId: result.batchId,
        nowIso: finishedIso,
        lastError: result.retryableFailures[0]?.error ?? result.error,
      });
    }

    const nonRetryableIds = result.nonRetryableFailures.map((f) => f.eventId);
    if (nonRetryableIds.length > 0) {
      await this.deps.deliveryStateRepository.markStatus({
        eventIds: nonRetryableIds,
        sinkId,
        status: 'failed',
        batchId: result.batchId,
        nowIso: finishedIso,
        lastError: result.nonRetryableFailures[0]?.error ?? result.error,
      });
    }

    const trackedIds = new Set([
      ...result.acceptedEventIds,
      ...retryableIds,
      ...nonRetryableIds,
    ]);
    const remainingRejected = result.rejectedEventIds.filter(
      (id) => !trackedIds.has(id),
    );
    if (remainingRejected.length > 0) {
      await this.deps.deliveryStateRepository.markStatus({
        eventIds: remainingRejected,
        sinkId,
        status: 'failed',
        batchId: result.batchId,
        nowIso: finishedIso,
        lastError: result.error,
      });
    }
  }

  async exportIncremental(input: {
    readonly format: ExportFormat;
    readonly filter?: ExportFilter;
    readonly batchSize?: number;
    readonly onlyFailed?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<ExportOperationResult> {
    const nowIso = new Date(this.now()).toISOString();
    const sinkId = this.deps.fileSink.id;
    const batchSize = Math.min(
      500,
      Math.max(1, input.batchSize ?? this.defaultBatchSize),
    );

    await this.deps.deliveryStateRepository.recoverInterrupted(sinkId, nowIso);
    const existingStates =
      await this.deps.deliveryStateRepository.listBySink(sinkId);
    const deliveredSet = new Set<string>();
    const failedSet = new Set<string>();
    for (const row of existingStates) {
      if (row.status === 'delivered') {
        deliveredSet.add(row.eventId);
      } else if (row.status === 'failed') {
        failedSet.add(row.eventId);
      }
    }

    const candidates = await this.deps.outboxRepository.list({
      ...(input.filter?.sourceId !== undefined
        ? { sourceId: input.filter.sourceId }
        : {}),
      ...(input.filter?.contentType !== undefined
        ? { contentType: input.filter.contentType }
        : {}),
      ...(input.filter?.fromDate !== undefined
        ? { fromDate: input.filter.fromDate }
        : {}),
      ...(input.filter?.toDate !== undefined
        ? { toDate: input.filter.toDate }
        : {}),
      limit: batchSize,
    });

    const eligible = candidates.filter((event) => {
      if (deliveredSet.has(event.eventId)) {
        return false;
      }
      if (input.onlyFailed) {
        return failedSet.has(event.eventId);
      }
      return true;
    });

    if (eligible.length === 0) {
      return {
        batch: null,
        exportedCount: 0,
        result: null,
        error: null,
      };
    }

    const batchId = this.createBatchId();
    const claimedIds = await this.deps.deliveryStateRepository.claimEvents({
      eventIds: eligible.map((event) => event.eventId),
      sinkId,
      batchId,
      ownerId: batchId,
      nowIso,
      leaseDurationMs: this.leaseDurationMs,
    });

    if (claimedIds.length === 0) {
      return {
        batch: null,
        exportedCount: 0,
        result: null,
        error: null,
      };
    }

    const claimedSet = new Set(claimedIds);
    const claimedEvents = eligible
      .filter((event) => claimedSet.has(event.eventId))
      .map(toCollectionEvent);

    const deliveryBatch: DeliveryBatch = {
      schemaVersion: DELIVERY_BATCH_SCHEMA_VERSION,
      batchId,
      createdAt: nowIso,
      recordCount: claimedEvents.length,
      events: claimedEvents,
    };

    const meta = await this.deps.fileSink.deliverWithMeta(
      deliveryBatch,
      input.format,
      input.signal !== undefined ? { signal: input.signal } : undefined,
    );

    const finishedIso = new Date(this.now()).toISOString();
    await this.applyDeliveryResult(meta.result, sinkId, finishedIso);

    const batchEntity: ExportBatchEntity = {
      batchId,
      sinkId,
      format: input.format,
      mode: 'incremental',
      status: meta.result.status,
      eventIds: claimedIds,
      recordCount: claimedEvents.length,
      downloadId: meta.downloadId,
      filename: meta.filename,
      error: meta.result.error,
      createdAt: nowIso,
      completedAt: meta.result.status === 'processing' ? null : finishedIso,
    };
    await this.deps.exportBatchRepository.save(batchEntity);

    return {
      batch: batchEntity,
      exportedCount: claimedEvents.length,
      result: meta.result,
      error: meta.result.error,
    };
  }

  async exportSnapshot(input: {
    readonly format: ExportFormat;
    readonly filter?: ExportFilter;
    readonly pageSize?: number;
  }): Promise<ExportOperationResult> {
    const nowIso = new Date(this.now()).toISOString();
    const batchId = this.createBatchId();
    const pageSize = Math.min(200, Math.max(1, input.pageSize ?? 100));
    const records: FinancialRecord[] = [];
    let offset = 0;

    while (true) {
      const page = await this.deps.recordRepository.query({
        offset,
        limit: pageSize,
        ...(input.filter?.sourceId !== undefined
          ? { sourceId: input.filter.sourceId }
          : {}),
        ...(input.filter?.contentType !== undefined
          ? { type: input.filter.contentType }
          : {}),
      });
      for (const item of page.items) {
        if (
          input.filter?.fromDate !== undefined &&
          Date.parse(item.firstCollectedAt) < Date.parse(input.filter.fromDate)
        ) {
          continue;
        }
        if (
          input.filter?.toDate !== undefined &&
          Date.parse(item.firstCollectedAt) > Date.parse(input.filter.toDate)
        ) {
          continue;
        }
        records.push(toRecordSnapshot(item));
      }
      if (!page.hasMore) {
        break;
      }
      offset += page.items.length;
    }

    return this.saveNonIncrementalExport({
      batchId,
      mode: 'snapshot',
      format: input.format,
      eventIds: [],
      recordCount: records.length,
      content:
        input.format === 'jsonl'
          ? formatSnapshotAsJsonl(records)
          : formatSnapshotAsJson(records, { batchId, createdAt: nowIso }),
      createdAt: nowIso,
    });
  }

  async replayEvents(input: {
    readonly format: ExportFormat;
    readonly filter?: ExportFilter;
    readonly limit?: number;
  }): Promise<ExportOperationResult> {
    const nowIso = new Date(this.now()).toISOString();
    const batchId = this.createBatchId();
    const outboxRows = await this.deps.outboxRepository.list({
      ...(input.filter?.sourceId !== undefined
        ? { sourceId: input.filter.sourceId }
        : {}),
      ...(input.filter?.contentType !== undefined
        ? { contentType: input.filter.contentType }
        : {}),
      ...(input.filter?.fromDate !== undefined
        ? { fromDate: input.filter.fromDate }
        : {}),
      ...(input.filter?.toDate !== undefined
        ? { toDate: input.filter.toDate }
        : {}),
      limit: input.limit ?? 500,
    });
    const events = outboxRows.map(toCollectionEvent);
    const deliveryBatch: DeliveryBatch = {
      schemaVersion: DELIVERY_BATCH_SCHEMA_VERSION,
      batchId,
      createdAt: nowIso,
      recordCount: events.length,
      events,
    };

    return this.saveNonIncrementalExport({
      batchId,
      mode: 'replay',
      format: input.format,
      eventIds: events.map((e) => e.eventId),
      recordCount: events.length,
      content:
        input.format === 'jsonl'
          ? formatEventsAsJsonl(events)
          : formatEventsAsJson(deliveryBatch),
      createdAt: nowIso,
    });
  }

  private async saveNonIncrementalExport(input: {
    readonly batchId: string;
    readonly mode: ExportMode;
    readonly format: ExportFormat;
    readonly eventIds: readonly string[];
    readonly recordCount: number;
    readonly content: string;
    readonly createdAt: string;
  }): Promise<ExportOperationResult> {
    const filename = buildExportFilename(
      input.mode,
      input.format,
      input.createdAt,
      input.batchId,
    );
    const mimeType =
      input.format === 'jsonl'
        ? 'application/x-ndjson;charset=utf-8'
        : 'application/json;charset=utf-8';

    const outcome = await this.deps.downloader.saveFile({
      filename,
      content: input.content,
      mimeType,
    });
    const finishedIso = new Date(this.now()).toISOString();
    const status =
      outcome.state === 'complete'
        ? 'delivered'
        : outcome.state === 'in_progress'
          ? 'processing'
          : 'failed';
    const error =
      status === 'failed'
        ? createStructuredError({
            code: 'DOWNLOAD_FAILED',
            category: 'DELIVERY_ERROR',
            message: outcome.errorMessage ?? 'Export download failed.',
            retryable: outcome.state !== 'cancelled',
          })
        : null;

    const batchEntity: ExportBatchEntity = {
      batchId: input.batchId,
      sinkId: this.deps.fileSink.id,
      format: input.format,
      mode: input.mode,
      status,
      eventIds: input.eventIds,
      recordCount: input.recordCount,
      downloadId: outcome.downloadId,
      filename: outcome.filename,
      error,
      createdAt: input.createdAt,
      completedAt: status === 'processing' ? null : finishedIso,
    };
    await this.deps.exportBatchRepository.save(batchEntity);

    return {
      batch: batchEntity,
      exportedCount: input.recordCount,
      result: null,
      error,
    };
  }

  async reconcileDownloadState(
    downloadId: number,
    state: 'complete' | 'interrupted',
    errorMessage: string | null = null,
  ): Promise<void> {
    const batch =
      await this.deps.exportBatchRepository.findByDownloadId(downloadId);
    if (!batch) {
      return;
    }
    const nowIso = new Date(this.now()).toISOString();
    const isComplete = state === 'complete';
    const error = isComplete
      ? null
      : createStructuredError({
          code: 'DOWNLOAD_INTERRUPTED',
          category: 'DELIVERY_ERROR',
          message: errorMessage ?? 'Download was interrupted.',
          retryable: true,
        });

    await this.deps.exportBatchRepository.save({
      ...batch,
      status: isComplete ? 'delivered' : 'failed',
      error,
      completedAt: nowIso,
    });

    if (batch.mode === 'incremental' && batch.eventIds.length > 0) {
      await this.deps.deliveryStateRepository.markStatus({
        eventIds: batch.eventIds,
        sinkId: batch.sinkId,
        status: isComplete ? 'delivered' : 'failed',
        batchId: batch.batchId,
        nowIso,
        lastError: error,
      });
    }
  }

  async getOverview(
    sinkId: string = FILE_EXPORT_SINK_ID,
  ): Promise<DeliveryOverview> {
    const [totalRecords, totalEvents, recentBatches] = await Promise.all([
      this.deps.recordRepository.count(),
      this.deps.outboxRepository.count(),
      this.deps.exportBatchRepository.listRecent(10),
    ]);
    const counts = await this.deps.deliveryStateRepository.getCounts(
      sinkId,
      totalEvents,
    );
    const lastDelivered = recentBatches.find((b) => b.status === 'delivered');

    return {
      sinkId,
      totalRecords,
      totalEvents,
      pendingCount: counts.pending,
      processingCount: counts.processing,
      deliveredCount: counts.delivered,
      failedCount: counts.failed,
      lastExportAt: lastDelivered?.completedAt ?? null,
      recentBatches,
    };
  }
}
