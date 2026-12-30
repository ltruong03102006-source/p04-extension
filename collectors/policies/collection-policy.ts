import { z } from 'zod';
import {
  collectionModeSchema,
  sourceIdSchema,
  sourceStatusSchema,
} from '@/core/contracts';
import { structuredErrorSchema } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';

export const collectionTriggerSchema = z.enum([
  'user_start',
  'user_resume',
  'manual_run',
  'scheduled_alarm',
  'browser_startup',
  'recovery',
  'social_event',
]);

export type CollectionTrigger = z.infer<typeof collectionTriggerSchema>;

export const desiredCollectionStateSchema = z.enum([
  'running',
  'paused',
  'stopped',
]);

export type DesiredCollectionState = z.infer<
  typeof desiredCollectionStateSchema
>;

export const collectionJobStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

export type CollectionJobStatus = z.infer<typeof collectionJobStatusSchema>;

export const collectionConfigSchema = z
  .object({
    globalConcurrency: z.number().int().positive().max(20),
    perSourceConcurrency: z.number().int().positive().max(5),
    defaultPollingIntervalMs: z.number().int().positive(),
    maxRetries: z.number().int().nonnegative().max(10),
    baseRetryDelayMs: z.number().int().positive(),
    maxBackoffMs: z.number().int().positive(),
    requestTimeoutMs: z.number().int().positive(),
    maxJobDurationMs: z.number().int().positive(),
    maxPagesPerRun: z.number().int().positive().max(100),
    maxRecordsPerRun: z.number().int().positive().max(10_000),
    microBatchSize: z.number().int().positive().max(50),
    leaseDurationMs: z.number().int().positive(),
    revalidationIntervalMs: z.number().int().nonnegative(),
    minRequestIntervalMs: z.number().int().nonnegative(),
    maxRequestsPerWindow: z.number().int().positive(),
    rateLimitWindowMs: z.number().int().positive(),
  })
  .strict();

export type CollectionConfig = z.infer<typeof collectionConfigSchema>;

export const DEFAULT_COLLECTION_CONFIG: CollectionConfig = {
  globalConcurrency: 3,
  perSourceConcurrency: 1,
  defaultPollingIntervalMs: 60_000,
  maxRetries: 3,
  baseRetryDelayMs: 5_000,
  maxBackoffMs: 300_000,
  requestTimeoutMs: 15_000,
  maxJobDurationMs: 60_000,
  maxPagesPerRun: 5,
  maxRecordsPerRun: 20,
  microBatchSize: 5,
  leaseDurationMs: 90_000,
  revalidationIntervalMs: 3_600_000,
  minRequestIntervalMs: 100,
  maxRequestsPerWindow: 60,
  rateLimitWindowMs: 60_000,
};

export const COLLECTION_DESIRED_STATE_KEY = 'collection.desired_state';

export const collectionRunMetricsSchema = z
  .object({
    discoveredCount: z.number().int().nonnegative(),
    fetchedCount: z.number().int().nonnegative(),
    receivedCount: z.number().int().nonnegative().default(0),
    acceptedCount: z.number().int().nonnegative().default(0),
    rejectedCount: z.number().int().nonnegative().default(0),
    quarantinedCount: z.number().int().nonnegative().default(0),
    duplicateCount: z.number().int().nonnegative().default(0),
    insertedCount: z.number().int().nonnegative(),
    updatedCount: z.number().int().nonnegative(),
    unchangedCount: z.number().int().nonnegative(),
    prefetchSkippedCount: z.number().int().nonnegative(),
    invalidCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    requestCount: z.number().int().nonnegative(),
    retryCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    checkpointCommitted: z.boolean(),
    catchUpIncomplete: z.boolean(),
  })
  .strict();

export type CollectionRunMetrics = z.infer<typeof collectionRunMetricsSchema>;

export const createEmptyRunMetrics = (): CollectionRunMetrics => ({
  discoveredCount: 0,
  fetchedCount: 0,
  receivedCount: 0,
  acceptedCount: 0,
  rejectedCount: 0,
  quarantinedCount: 0,
  duplicateCount: 0,
  insertedCount: 0,
  updatedCount: 0,
  unchangedCount: 0,
  prefetchSkippedCount: 0,
  invalidCount: 0,
  failedCount: 0,
  requestCount: 0,
  retryCount: 0,
  durationMs: 0,
  checkpointCommitted: false,
  catchUpIncomplete: false,
});

export const sourceStateSnapshotSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    enabled: z.boolean(),
    status: sourceStatusSchema,
    nextRunAt: isoUtcTimestampSchema.nullable(),
    cooldownUntil: isoUtcTimestampSchema.nullable(),
    lastRunAt: isoUtcTimestampSchema.nullable(),
    lastSuccessfulRunAt: isoUtcTimestampSchema.nullable(),
    retryAttempt: z.number().int().nonnegative(),
    consecutiveFailures: z.number().int().nonnegative(),
    catchUpIncomplete: z.boolean(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export type SourceStateSnapshot = z.infer<typeof sourceStateSnapshotSchema>;

export const collectionRunSummarySchema = z
  .object({
    runId: z.string().min(1),
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    mode: collectionModeSchema,
    trigger: collectionTriggerSchema,
    status: collectionJobStatusSchema,
    attempt: z.number().int().positive(),
    startedAt: isoUtcTimestampSchema,
    completedAt: isoUtcTimestampSchema.nullable(),
    metrics: collectionRunMetricsSchema,
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type CollectionRunSummary = z.infer<typeof collectionRunSummarySchema>;
