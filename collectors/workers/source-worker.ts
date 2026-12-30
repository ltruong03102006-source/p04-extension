import {
  CHECKPOINT_SCHEMA_VERSION,
  type CollectionCheckpoint,
  type CollectionMode,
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
  type RecordPersistencePort,
} from '@/persistence';
import type {
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceAdapter,
} from '../contracts';
import { ProcessingPipeline } from '../pipeline';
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
  readonly quarantine?: ConstructorParameters<typeof ProcessingPipeline>[1];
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
  private readonly pipeline: ProcessingPipeline;

  constructor(private readonly deps: SourceWorkerDependencies) {
    this.now = deps.now ?? (() => Date.now());
    this.createRunId =
      deps.createRunId ??
      (() => `run_${this.now()}_${(runCounter += 1)}`);
    this.pipeline = new ProcessingPipeline(deps.persistence, deps.quarantine);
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

    const jobDeadlineMs = startMs + this.deps.config.maxJobDurationMs;
    const safetyBufferMs = Math.min(5_000, Math.floor(this.deps.config.maxJobDurationMs * 0.1));
    const microBatchSize = Math.max(1, this.deps.config.microBatchSize);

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
      let budgetExhausted = false;
      const seenCursors = new Set<string>();

      const flushMicroBatch = async (
        batchRecords: RawSourceRecord[],
        isFinalBatch: boolean,
        pageHasMore: boolean,
        nextCursor: string | null,
      ): Promise<void> => {
        if (batchRecords.length === 0) {
          return;
        }
        const batchCollectedAt = new Date(this.now()).toISOString();
        const baseCheckpoint: CollectionCheckpoint = {
          schemaVersion: CHECKPOINT_SCHEMA_VERSION,
          sourceId: input.sourceId,
          scopeId: input.scopeId,
          cursor:
            isFinalBatch && !pageHasMore
              ? null
              : (nextCursor ?? checkpoint?.cursor ?? null),
          highWatermark,
          lastSeenExternalId,
          lastSuccessfulCollectedAt: batchCollectedAt,
        };
        const pipelineResult = await this.pipeline.processBatch({
          rawRecords: batchRecords,
          adapter,
          collectedAt: batchCollectedAt,
          checkpoint: baseCheckpoint,
          runId,
          ownershipGuard: { ownerId: runId, generation },
        });
        metrics = {
          ...metrics,
          receivedCount: metrics.receivedCount + batchRecords.length,
          acceptedCount: metrics.acceptedCount + pipelineResult.validCount,
          rejectedCount: metrics.rejectedCount + pipelineResult.rejectedCount,
          quarantinedCount: metrics.quarantinedCount + pipelineResult.quarantinedCount,
          invalidCount: metrics.invalidCount + pipelineResult.invalidCount,
          insertedCount: metrics.insertedCount + pipelineResult.insertedCount,
          updatedCount: metrics.updatedCount + pipelineResult.updatedCount,
          unchangedCount:
            metrics.unchangedCount + pipelineResult.unchangedCount,
          failedCount: metrics.failedCount + pipelineResult.failedCount,
          checkpointCommitted:
            metrics.checkpointCommitted || pipelineResult.checkpointCommitted,
        };
        await this.deps.runRepository.save({
          ...runRecord,
          metrics,
        });
        if (pipelineResult.errors.length > 0) {
          throw (
            pipelineResult.errors[0] ??
            createStructuredError({
              code: 'INVALID_RECORD',
              category: 'VALIDATION_ERROR',
              message: 'Batch contained invalid records.',
              sourceId: input.sourceId,
              retryable: false,
            })
          );
        }
        highWatermark = pipelineResult.highWatermark;
        lastSeenExternalId = pipelineResult.lastSeenExternalId;
        totalRecordsProcessed += pipelineResult.validCount;
      };

      if (cursor !== null) {
        seenCursors.add(cursor);
      }

      while (
        hasMore &&
        !budgetExhausted &&
        pagesProcessed < this.deps.config.maxPagesPerRun &&
        totalRecordsProcessed < this.deps.config.maxRecordsPerRun
      ) {
        if (input.signal.aborted) {
          throw new DOMException('Collection job cancelled.', 'AbortError');
        }
        if (this.now() >= jobDeadlineMs - safetyBufferMs) {
          budgetExhausted = true;
          break;
        }

        const remaining =
          this.deps.config.maxRecordsPerRun - totalRecordsProcessed;
        const collectedAt = new Date(this.now()).toISOString();

        let pageRawRecords: readonly RawSourceRecord[] = [];
        let nextCursor: string | null = null;
        let pageHasMore = false;
        let alreadyFlushedMicroBatches = false;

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

          const bufferedBatch: RawSourceRecord[] = [];
          const refsToProcess = refs.slice(0, remaining);
          alreadyFlushedMicroBatches = true;

          for (const ref of refsToProcess) {
            if (input.signal.aborted) {
              await flushMicroBatch(bufferedBatch, false, true, cursor);
              throw new DOMException('Collection job cancelled.', 'AbortError');
            }
            if (this.now() >= jobDeadlineMs - safetyBufferMs) {
              budgetExhausted = true;
              break;
            }
            const decision = await this.pipeline.shouldFetchReference(ref, {
              revalidationIntervalMs: this.deps.config.revalidationIntervalMs,
              lastCollectedAt: checkpoint?.lastSuccessfulCollectedAt ?? null,
              nowMs: this.now(),
            });
            if (decision === 'skip') {
              metrics = {
                ...metrics,
                prefetchSkippedCount: metrics.prefetchSkippedCount + 1,
              };
              continue;
            }
            if (decision === 'conflict') {
              metrics = {
                ...metrics,
                invalidCount: metrics.invalidCount + 1,
              };
              continue;
            }

            try {
              await this.deps.rateLimiter.acquire(
                input.sourceId,
                jobTimeout.signal,
              );
            } catch (rateError) {
              if (
                rateError instanceof DOMException &&
                rateError.name === 'AbortError' &&
                !input.signal.aborted
              ) {
                budgetExhausted = true;
                break;
              }
              throw rateError;
            }

            metrics = { ...metrics, requestCount: metrics.requestCount + 1 };
            try {
              const detail = await adapter.fetchDetail(ref, {
                scopeId: input.scopeId,
                checkpoint,
                cursor,
                limit: 1,
                mode: input.mode,
                signal: jobTimeout.signal,
              });
              bufferedBatch.push(detail);
              metrics = {
                ...metrics,
                fetchedCount: metrics.fetchedCount + 1,
              };
            } catch (error) {
              if (
                error instanceof DOMException &&
                error.name === 'AbortError'
              ) {
                if (input.signal.aborted) {
                  await flushMicroBatch(bufferedBatch, false, true, cursor);
                  throw error;
                }
                budgetExhausted = true;
                break;
              }
              metrics = {
                ...metrics,
                failedCount: metrics.failedCount + 1,
              };
            }

            if (bufferedBatch.length >= microBatchSize) {
              await flushMicroBatch(
                bufferedBatch.splice(0, bufferedBatch.length),
                false,
                true,
                cursor,
              );
            }
          }

          if (bufferedBatch.length > 0) {
            await flushMicroBatch(
              bufferedBatch.splice(0, bufferedBatch.length),
              !budgetExhausted && refs.length <= remaining,
              budgetExhausted || refs.length > remaining,
              cursor,
            );
          }

          pageHasMore = budgetExhausted || refs.length > remaining;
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
              fetchedCount: metrics.fetchedCount + page.rawRecords.length,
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

        if (!alreadyFlushedMicroBatches) {
          for (
            let index = 0;
            index < pageRawRecords.length;
            index += microBatchSize
          ) {
            const slice = pageRawRecords.slice(index, index + microBatchSize);
            const isLast = index + microBatchSize >= pageRawRecords.length;
            await flushMicroBatch(
              slice,
              isLast && !pageHasMore,
              !isLast || pageHasMore,
              nextCursor,
            );
          }
          if (pageRawRecords.length === 0) {
            const baseCheckpoint: CollectionCheckpoint = {
              schemaVersion: CHECKPOINT_SCHEMA_VERSION,
              sourceId: input.sourceId,
              scopeId: input.scopeId,
              cursor: pageHasMore ? nextCursor : null,
              highWatermark,
              lastSeenExternalId,
              lastSuccessfulCollectedAt: collectedAt,
            };
            const emptyResult = await this.pipeline.processBatch({
              rawRecords: [],
              adapter,
              collectedAt,
              checkpoint: baseCheckpoint,
              ownershipGuard: { ownerId: runId, generation },
            });
            metrics = {
              ...metrics,
              checkpointCommitted:
                metrics.checkpointCommitted || emptyResult.checkpointCommitted,
            };
          }
        }

        pagesProcessed += 1;
        cursor = nextCursor;
        hasMore =
          !budgetExhausted && pageHasMore && !alreadyFlushedMicroBatches
            ? pageRawRecords.length > 0
            : false;
      }

      const endMs = this.now();
      const endIso = new Date(endMs).toISOString();
      const catchUpIncomplete = budgetExhausted || hasMore;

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
      const isJobTimeout =
        rawError instanceof DOMException &&
        rawError.name === 'AbortError' &&
        !input.signal.aborted;
      const structuredError = isJobTimeout
        ? createStructuredError({
            code: 'JOB_TIMEOUT',
            category: 'SOURCE_UNAVAILABLE',
            message: 'Collection job reached its execution time budget.',
            sourceId: input.sourceId,
            retryable: true,
          })
        : classifyError(rawError, input.sourceId);
      const isCancelled = structuredError.category === 'CANCELLED';
      const isRateLimited = structuredError.category === 'RATE_LIMITED';
      const isPermissionDenied =
        structuredError.category === 'PERMISSION_DENIED';
      const canRetry =
        !isCancelled &&
        !isPermissionDenied &&
        isRetryableStructuredError(structuredError) &&
        attempt <= this.deps.config.maxRetries;

      let cooldownUntil: string | null = null;
      let nextRunAt: string | null = null;
      let nextStatus: 'idle' | 'rate_limited' | 'permission_required' | 'error';

      if (isCancelled) {
        nextStatus = 'idle';
      } else if (isPermissionDenied) {
        nextRunAt = new Date(
          endMs + this.deps.config.maxBackoffMs,
        ).toISOString();
        nextStatus = 'permission_required';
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
