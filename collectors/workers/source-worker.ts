import {
  CHECKPOINT_SCHEMA_VERSION,
  financialRecordSchema,
  type CollectionCheckpoint,
  type CollectionMode,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
} from '@/core/contracts';
import {
  createStructuredError,
  structuredErrorSchema,
  type StructuredError,
} from '@/core/errors';
import {
  PersistenceError,
  type CheckpointRepository,
  type CollectionRunEntity,
  type DexieCollectionRunRepository,
  type DexieSourceStateRepository,
  type PersistRecordInput,
  type RecordPersistencePort,
} from '@/persistence';
import type {
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceAdapter,
} from '../contracts';
import {
  createEmptyRunMetrics,
  type CollectionConfig,
  type CollectionJobStatus,
  type CollectionRunMetrics,
  type CollectionTrigger,
} from '../policies';
import { RateLimitError, type SourceRateLimiter } from '../rate-limit';
import type { SourceRegistry } from '../registry';
import {
  computeRetryDelayMs,
  extractRetryAfterMs,
  isRetryableStructuredError,
} from '../retry';

export interface SourceWorkerDependencies {
  readonly registry: SourceRegistry;
  readonly persistence: RecordPersistencePort;
  readonly checkpointRepository: CheckpointRepository;
  readonly sourceStateRepository: DexieSourceStateRepository;
  readonly runRepository: DexieCollectionRunRepository;
  readonly rateLimiter: SourceRateLimiter;
  readonly config: CollectionConfig;
  readonly now?: () => number;
  readonly createRunId?: () => string;
}

export interface RunSourceJobInput {
  readonly sourceId: string;
  readonly scopeId: string;
  readonly mode: CollectionMode;
  readonly trigger: CollectionTrigger;
  readonly signal: AbortSignal;
  readonly attempt?: number;
}

export interface RunSourceJobResult {
  readonly runId: string;
  readonly sourceId: string;
  readonly scopeId: string;
  readonly status: CollectionJobStatus;
  readonly metrics: CollectionRunMetrics;
  readonly error: StructuredError | null;
  readonly skippedReason?: 'lease_held' | 'disabled' | 'cooldown';
}

const isDiscoverable = (
  adapter: SourceAdapter,
): adapter is DiscoverableSourceAdapter =>
  adapter.capabilities.supportsDiscovery &&
  'discover' in adapter &&
  typeof adapter.discover === 'function';

const isDetailFetchable = (
  adapter: SourceAdapter,
): adapter is DetailFetchableSourceAdapter =>
  adapter.capabilities.supportsDetailFetch &&
  'fetchDetail' in adapter &&
  typeof adapter.fetchDetail === 'function';

const toPersistInput = (
  record: FinancialRecord,
  collectedAt: string,
): PersistRecordInput => ({
  sourceId: record.sourceId,
  externalId: record.externalId,
  identityScope: null,
  type: record.type,
  title: record.title,
  content: record.content,
  canonicalUrl: record.canonicalUrl,
  author: record.author,
  parentId: record.parentId,
  publishedAt: record.publishedAt,
  sourceUpdatedAt: record.sourceUpdatedAt,
  collectedAt,
  metadata: record.metadata,
});

const classifyError = (
  error: unknown,
  sourceId: string,
): StructuredError => {
  if (error instanceof RateLimitError) {
    return error.details;
  }
  if (error instanceof PersistenceError) {
    return error.details;
  }
  const parsedStructured = structuredErrorSchema.safeParse(error);
  if (parsedStructured.success) {
    return parsedStructured.data;
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return createStructuredError({
      code: 'COLLECTION_CANCELLED',
      category: 'CANCELLED',
      message: 'Collection job was cancelled.',
      sourceId,
      retryable: false,
    });
  }
  if (error instanceof Error && /rate.?limit/i.test(error.message)) {
    return createStructuredError({
      code: 'SOURCE_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: error.message,
      sourceId,
      retryable: true,
    });
  }
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : 'Source collection failed.';
  const isNetworkLike =
    error instanceof Error && /network|timeout|temporary|5\d\d/i.test(message);
  return createStructuredError({
    code: isNetworkLike ? 'NETWORK_FAILURE' : 'SOURCE_COLLECTION_ERROR',
    category: isNetworkLike ? 'NETWORK_ERROR' : 'SOURCE_UNAVAILABLE',
    message,
    sourceId,
    retryable: isNetworkLike,
  });
};

const withTimeoutSignal = (
  parentSignal: AbortSignal,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } => {
  const controller = new AbortController();
  const onParentAbort = (): void => {
    controller.abort(parentSignal.reason);
  };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Collection request timed out.', 'AbortError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
};

let runCounter = 0;

export class SourceWorker {
  private readonly now: () => number;
  private readonly createRunId: () => string;

  constructor(private readonly deps: SourceWorkerDependencies) {
    this.now = deps.now ?? (() => Date.now());
    this.createRunId =
      deps.createRunId ??
      (() => `run_${this.now()}_${(runCounter += 1)}`);
  }

  async execute(input: RunSourceJobInput): Promise<RunSourceJobResult> {
    const startMs = this.now();
    const startIso = new Date(startMs).toISOString();
    const runId = this.createRunId();

    const currentState = await this.deps.sourceStateRepository.ensure(
      input.sourceId,
      input.scopeId,
      startIso,
      true,
    );

    if (!currentState.enabled) {
      return {
        runId,
        sourceId: input.sourceId,
        scopeId: input.scopeId,
        status: 'cancelled',
        metrics: createEmptyRunMetrics(),
        error: null,
        skippedReason: 'disabled',
      };
    }

    this.deps.rateLimiter.restoreCooldown(
      input.sourceId,
      currentState.cooldownUntil,
    );

    const cooldownUntilMs = this.deps.rateLimiter.getCooldownUntil(
      input.sourceId,
    );
    if (cooldownUntilMs !== null) {
      return {
        runId,
        sourceId: input.sourceId,
        scopeId: input.scopeId,
        status: 'cancelled',
        metrics: createEmptyRunMetrics(),
        error: null,
        skippedReason: 'cooldown',
      };
    }

    const lease = await this.deps.sourceStateRepository.acquireLease({
      sourceId: input.sourceId,
      scopeId: input.scopeId,
      ownerId: runId,
      nowIso: startIso,
      leaseDurationMs: this.deps.config.leaseDurationMs,
    });

    if (!lease.acquired) {
      return {
        runId,
        sourceId: input.sourceId,
        scopeId: input.scopeId,
        status: 'cancelled',
        metrics: createEmptyRunMetrics(),
        error: null,
        skippedReason: 'lease_held',
      };
    }

    const generation = lease.state.leaseGeneration;
    const attempt = input.attempt ?? currentState.retryAttempt + 1;
    let metrics: CollectionRunMetrics = createEmptyRunMetrics();

    const runRecord: CollectionRunEntity = {
      runId,
      sourceId: input.sourceId,
      scopeId: input.scopeId,
      mode: input.mode,
      trigger: input.trigger,
      status: 'running',
      attempt,
      startedAt: startIso,
      completedAt: null,
      metrics,
      error: null,
      leaseGeneration: generation,
    };
    await this.deps.runRepository.save(runRecord);

    const jobTimeout = withTimeoutSignal(
      input.signal,
      this.deps.config.maxJobDurationMs,
    );

    try {
      const adapter = this.deps.registry.resolve(input.sourceId);
      const checkpoint = await this.deps.checkpointRepository.get(
        input.sourceId,
        input.scopeId,
      );

      let cursor: string | null =
        lease.state.continuationCursor ?? checkpoint?.cursor ?? null;
      let lastSeenExternalId: string | null =
        checkpoint?.lastSeenExternalId ?? null;
      let highWatermark: string | null = checkpoint?.highWatermark ?? null;
      let pagesProcessed = 0;
      let totalRecordsProcessed = 0;
      let hasMore = true;
      const seenCursors = new Set<string>();

      if (cursor !== null) {
        seenCursors.add(cursor);
      }

      while (
        hasMore &&
        pagesProcessed < this.deps.config.maxPagesPerRun &&
        totalRecordsProcessed < this.deps.config.maxRecordsPerRun
      ) {
        if (jobTimeout.signal.aborted) {
          throw new DOMException('Collection job aborted.', 'AbortError');
        }

        const remaining =
          this.deps.config.maxRecordsPerRun - totalRecordsProcessed;
        const collectedAt = new Date(this.now()).toISOString();

        let pageRawRecords: readonly RawSourceRecord[] = [];
        let nextCursor: string | null = null;
        let pageHasMore = false;

        if (isDiscoverable(adapter) && isDetailFetchable(adapter)) {
          await this.deps.rateLimiter.acquire(
            input.sourceId,
            jobTimeout.signal,
          );
          metrics = { ...metrics, requestCount: metrics.requestCount + 1 };

          const refs: readonly SourceItemReference[] = await adapter.discover({
            scopeId: input.scopeId,
            checkpoint,
            cursor,
            limit: remaining,
            mode: input.mode,
            signal: jobTimeout.signal,
          });
          metrics = {
            ...metrics,
            discoveredCount: metrics.discoveredCount + refs.length,
          };

          const fetchedRaw: RawSourceRecord[] = [];
          for (const ref of refs.slice(0, remaining)) {
            const lookup = await this.deps.persistence.lookupPrefetchStatus(ref);
            if (lookup.status === 'known') {
              metrics = {
                ...metrics,
                prefetchSkippedCount: metrics.prefetchSkippedCount + 1,
              };
              continue;
            }
            if (lookup.status === 'identity-conflict') {
              throw createStructuredError({
                code: 'IDENTITY_CONFLICT',
                category: 'IDENTITY_ERROR',
                message: 'Pre-fetch identity conflict detected.',
                sourceId: input.sourceId,
                retryable: false,
              });
            }
            await this.deps.rateLimiter.acquire(
              input.sourceId,
              jobTimeout.signal,
            );
            metrics = { ...metrics, requestCount: metrics.requestCount + 1 };
            const detail = await adapter.fetchDetail(ref, {
              scopeId: input.scopeId,
              checkpoint,
              cursor,
              limit: 1,
              mode: input.mode,
              signal: jobTimeout.signal,
            });
            fetchedRaw.push(detail);
          }
          pageRawRecords = fetchedRaw;
          pageHasMore = false;
        } else {
          await this.deps.rateLimiter.acquire(
            input.sourceId,
            jobTimeout.signal,
          );
          metrics = { ...metrics, requestCount: metrics.requestCount + 1 };

          const reqTimeout = withTimeoutSignal(
            jobTimeout.signal,
            this.deps.config.requestTimeoutMs,
          );
          try {
            const page = await adapter.collect({
              scopeId: input.scopeId,
              checkpoint,
              cursor,
              limit: remaining,
              mode: input.mode,
              signal: reqTimeout.signal,
            });
            pageRawRecords = page.rawRecords;
            nextCursor = page.nextCursor;
            pageHasMore = page.hasMore;
            metrics = {
              ...metrics,
              discoveredCount:
                metrics.discoveredCount + page.rawRecords.length,
            };
          } finally {
            reqTimeout.cleanup();
          }
        }

        if (pageHasMore && nextCursor !== null) {
          if (seenCursors.has(nextCursor)) {
            throw createStructuredError({
              code: 'REPEATED_CURSOR',
              category: 'INVALID_PAYLOAD',
              message: `Pagination returned repeated cursor "${nextCursor}".`,
              sourceId: input.sourceId,
              retryable: false,
            });
          }
          seenCursors.add(nextCursor);
        }

        const normalizedInputs: PersistRecordInput[] = [];
        for (const raw of pageRawRecords) {
          const normalized = financialRecordSchema.parse(adapter.normalize(raw));
          normalizedInputs.push(toPersistInput(normalized, collectedAt));
          if (normalized.externalId !== null) {
            lastSeenExternalId = normalized.externalId;
          }
          if (
            normalized.publishedAt !== null &&
            (highWatermark === null ||
              Date.parse(normalized.publishedAt) > Date.parse(highWatermark))
          ) {
            highWatermark = normalized.publishedAt;
          }
        }

        metrics = {
          ...metrics,
          fetchedCount: metrics.fetchedCount + normalizedInputs.length,
        };

        const nextCheckpoint: CollectionCheckpoint = {
          schemaVersion: CHECKPOINT_SCHEMA_VERSION,
          sourceId: input.sourceId,
          scopeId: input.scopeId,
          cursor: pageHasMore ? nextCursor : null,
          highWatermark,
          lastSeenExternalId,
          lastSuccessfulCollectedAt: collectedAt,
        };

        const batchResult = await this.deps.persistence.persistWithCheckpoint(
          normalizedInputs,
          nextCheckpoint,
          { ownerId: runId, generation },
        );

        metrics = {
          ...metrics,
          insertedCount: metrics.insertedCount + batchResult.inserted,
          updatedCount: metrics.updatedCount + batchResult.updated,
          unchangedCount: metrics.unchangedCount + batchResult.unchanged,
          failedCount: metrics.failedCount + batchResult.failed,
          checkpointCommitted: true,
        };

        pagesProcessed += 1;
        totalRecordsProcessed += normalizedInputs.length;
        cursor = nextCursor;
        hasMore = pageHasMore && pageRawRecords.length > 0;
      }

      const endMs = this.now();
      const endIso = new Date(endMs).toISOString();
      const catchUpIncomplete =
        hasMore || totalRecordsProcessed >= this.deps.config.maxRecordsPerRun;

      metrics = {
        ...metrics,
        durationMs: Math.max(0, endMs - startMs),
        catchUpIncomplete,
      };

      const nextRunAt = new Date(
        endMs +
          (catchUpIncomplete
            ? Math.min(5_000, this.deps.config.defaultPollingIntervalMs)
            : this.deps.config.defaultPollingIntervalMs),
      ).toISOString();

      await this.deps.sourceStateRepository.releaseLease(
        input.sourceId,
        input.scopeId,
        runId,
        generation,
        {
          status: 'idle',
          nextRunAt,
          cooldownUntil: null,
          lastSuccessfulRunAt: endIso,
          retryAttempt: 0,
          consecutiveFailures: 0,
          continuationCursor: catchUpIncomplete ? cursor : null,
          catchUpIncomplete,
          lastError: null,
        },
        endIso,
      );

      await this.deps.runRepository.save({
        ...runRecord,
        status: 'completed',
        completedAt: endIso,
        metrics,
        error: null,
      });

      return {
        runId,
        sourceId: input.sourceId,
        scopeId: input.scopeId,
        status: 'completed',
        metrics,
        error: null,
      };
    } catch (rawError) {
      const endMs = this.now();
      const endIso = new Date(endMs).toISOString();
      const structuredError = classifyError(rawError, input.sourceId);
      const isCancelled = structuredError.category === 'CANCELLED';
      const isRateLimited = structuredError.category === 'RATE_LIMITED';
      const canRetry =
        !isCancelled &&
        isRetryableStructuredError(structuredError) &&
        attempt <= this.deps.config.maxRetries;

      let cooldownUntil: string | null = null;
      let nextRunAt: string | null = null;
      let nextStatus: 'idle' | 'rate_limited' | 'error';

      if (isCancelled) {
        nextStatus = 'idle';
      } else if (isRateLimited) {
        const retryAfterMs =
          extractRetryAfterMs(structuredError) ??
          computeRetryDelayMs(attempt, this.deps.config);
        const untilMs = this.deps.rateLimiter.applyCooldown(
          input.sourceId,
          retryAfterMs,
        );
        cooldownUntil = new Date(untilMs).toISOString();
        nextRunAt = cooldownUntil;
        nextStatus = 'rate_limited';
      } else if (canRetry) {
        const retryAfterMs = extractRetryAfterMs(structuredError);
        const delayMs = computeRetryDelayMs(
          attempt,
          this.deps.config,
          retryAfterMs,
        );
        nextRunAt = new Date(endMs + delayMs).toISOString();
        nextStatus = 'error';
      } else {
        nextRunAt = new Date(
          endMs + this.deps.config.defaultPollingIntervalMs,
        ).toISOString();
        nextStatus = 'error';
      }

      metrics = {
        ...metrics,
        durationMs: Math.max(0, endMs - startMs),
        retryCount: canRetry ? 1 : 0,
      };

      await this.deps.sourceStateRepository.releaseLease(
        input.sourceId,
        input.scopeId,
        runId,
        generation,
        {
          status: nextStatus,
          ...(nextRunAt !== null ? { nextRunAt } : {}),
          ...(cooldownUntil !== null ? { cooldownUntil } : {}),
          retryAttempt: canRetry ? attempt : 0,
          consecutiveFailures: isCancelled
            ? currentState.consecutiveFailures
            : currentState.consecutiveFailures + 1,
          lastError: isCancelled ? null : structuredError,
        },
        endIso,
      );

      await this.deps.runRepository.save({
        ...runRecord,
        status: isCancelled ? 'cancelled' : 'failed',
        completedAt: endIso,
        metrics,
        error: structuredError,
      });

      return {
        runId,
        sourceId: input.sourceId,
        scopeId: input.scopeId,
        status: isCancelled ? 'cancelled' : 'failed',
        metrics,
        error: structuredError,
      };
    } finally {
      jobTimeout.cleanup();
    }
  }
}
