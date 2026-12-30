import {
  financialRecordSchema,
  rawSourceRecordSchema,
  type CollectionCheckpoint,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
  type SocialRecord,
} from '@/core/contracts';
import {
  createStructuredError,
  createValidationError,
  type StructuredError,
} from '@/core/errors';
import {
  IdentityPolicyError,
  normalizeCanonicalUrl,
  type UrlNormalizationPolicy,
} from '@/core/identity';
import type { JsonValue } from '@/core/validation';
import type {
  PersistRecordInput,
  PrefetchLookupResult,
  RecordPersistencePort,
} from '@/persistence';
import type { SourceAdapter } from '../contracts';
import type { SocialQualityResult } from '../social/social-quality-gate';

const SENSITIVE_KEY_PATTERN =
  /^(cookie|cookies|authorization|access_?token|session_?token|password|secret|api_?key)$/i;

const findSensitiveKey = (value: JsonValue): string | null => {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findSensitiveKey(item);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      return key;
    }
    const found = findSensitiveKey(nested);
    if (found !== null) {
      return found;
    }
  }
  return null;
};

export type PrefetchDecision = 'fetch' | 'skip' | 'conflict';

export interface PrefetchDecisionOptions {
  readonly revalidationIntervalMs?: number;
  readonly lastCollectedAt?: string | null;
  readonly nowMs?: number;
}

export const evaluatePrefetchDecision = (
  lookup: PrefetchLookupResult,
  options: PrefetchDecisionOptions = {},
): PrefetchDecision => {
  if (lookup.status === 'identity-conflict') {
    return 'conflict';
  }
  if (
    lookup.status === 'unknown' ||
    lookup.status === 'potentially-updated'
  ) {
    return 'fetch';
  }
  const intervalMs = options.revalidationIntervalMs;
  if (
    intervalMs !== undefined &&
    intervalMs > 0 &&
    options.lastCollectedAt !== null &&
    options.lastCollectedAt !== undefined
  ) {
    const nowMs = options.nowMs ?? Date.now();
    const lastMs = Date.parse(options.lastCollectedAt);
    if (Number.isFinite(lastMs) && nowMs - lastMs >= intervalMs) {
      return 'fetch';
    }
  }
  return 'skip';
};

export type NormalizeRecordResult =
  | {
      readonly ok: true;
      readonly record: FinancialRecord;
      readonly input: PersistRecordInput;
    }
  | {
      readonly ok: false;
      readonly error: StructuredError;
    };

export const normalizeAndValidateRecord = (
  rawRecord: RawSourceRecord,
  adapter: SourceAdapter,
  collectedAt: string,
  urlPolicy?: UrlNormalizationPolicy,
): NormalizeRecordResult => {
  const parsedRaw = rawSourceRecordSchema.safeParse(rawRecord);
  if (!parsedRaw.success) {
    return {
      ok: false,
      error: createValidationError(
        'Invalid raw source record.',
        parsedRaw.error,
        adapter.id,
      ),
    };
  }

  let normalizedCandidate: FinancialRecord;
  try {
    normalizedCandidate = adapter.normalize(parsedRaw.data);
  } catch (error) {
    return {
      ok: false,
      error: createStructuredError({
        code: 'NORMALIZATION_FAILED',
        category: 'INVALID_PAYLOAD',
        message:
          error instanceof Error
            ? error.message
            : 'Adapter normalization failed.',
        sourceId: adapter.id,
        retryable: false,
      }),
    };
  }

  let canonicalUrl: string | null = normalizedCandidate.canonicalUrl;
  if (canonicalUrl !== null) {
    try {
      canonicalUrl = normalizeCanonicalUrl(canonicalUrl, urlPolicy);
    } catch (error) {
      if (error instanceof IdentityPolicyError) {
        return {
          ok: false,
          error: {
            ...error.details,
            sourceId: adapter.id,
          },
        };
      }
      return {
        ok: false,
        error: createStructuredError({
          code: 'INVALID_CANONICAL_URL',
          category: 'VALIDATION_ERROR',
          message: 'Canonical URL normalization failed.',
          sourceId: adapter.id,
          retryable: false,
        }),
      };
    }
  }

  const parsedRecord = financialRecordSchema.safeParse({
    ...normalizedCandidate,
    canonicalUrl,
  });

  if (!parsedRecord.success) {
    return {
      ok: false,
      error: createValidationError(
        'Normalized financial record failed schema validation.',
        parsedRecord.error,
        adapter.id,
      ),
    };
  }

  if (parsedRecord.data.sourceId !== parsedRaw.data.sourceId) {
    return {
      ok: false,
      error: createStructuredError({
        code: 'PROVENANCE_MISMATCH',
        category: 'VALIDATION_ERROR',
        message: 'Normalized record sourceId does not match raw source record.',
        sourceId: adapter.id,
        retryable: false,
      }),
    };
  }

  const sensitiveKey = findSensitiveKey(parsedRecord.data.metadata);
  if (sensitiveKey !== null) {
    return {
      ok: false,
      error: createStructuredError({
        code: 'SENSITIVE_DATA_REJECTED',
        category: 'VALIDATION_ERROR',
        message: `Metadata contains disallowed sensitive field "${sensitiveKey}".`,
        sourceId: adapter.id,
        retryable: false,
      }),
    };
  }

  const record = parsedRecord.data;
  const input: PersistRecordInput = {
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
    ...(urlPolicy !== undefined ? { urlPolicy } : {}),
  };

  return {
    ok: true,
    record,
    input,
  };
};

export interface PipelineBatchInput {
  readonly rawRecords: readonly RawSourceRecord[];
  readonly adapter: SourceAdapter;
  readonly collectedAt: string;
  readonly checkpoint: CollectionCheckpoint;
  readonly ownershipGuard?: {
    readonly ownerId: string;
    readonly generation: number;
  };
  readonly urlPolicy?: UrlNormalizationPolicy;
  readonly runId?: string;
}

export interface PipelineBatchResult {
  readonly validCount: number;
  readonly invalidCount: number;
  readonly rejectedCount: number;
  readonly quarantinedCount: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly failedCount: number;
  readonly checkpointCommitted: boolean;
  readonly highWatermark: string | null;
  readonly lastSeenExternalId: string | null;
  readonly errors: readonly StructuredError[];
}

export class ProcessingPipeline {
  constructor(
    private readonly persistence: RecordPersistencePort,
    private readonly quarantine?: {
      store(record: SocialRecord, result: SocialQualityResult): Promise<{ readonly observationCount: number }>;
    },
  ) {}

  async shouldFetchReference(
    reference: SourceItemReference,
    options: PrefetchDecisionOptions = {},
  ): Promise<PrefetchDecision> {
    const lookup = await this.persistence.lookupPrefetchStatus(reference);
    return evaluatePrefetchDecision(lookup, options);
  }

  async processBatch(input: PipelineBatchInput): Promise<PipelineBatchResult> {
    const validInputs: PersistRecordInput[] = [];
    const errors: StructuredError[] = [];
    let rejectedCount = 0;
    let quarantinedCount = 0;
    let highWatermark: string | null = input.checkpoint.highWatermark;
    let lastSeenExternalId: string | null = input.checkpoint.lastSeenExternalId;

    for (const raw of input.rawRecords) {
      if (input.adapter.evaluateQuality) {
        const quality = input.adapter.evaluateQuality(
          raw,
          input.runId ?? null,
          input.collectedAt,
        );
        if (quality.decision === 'rejected') {
          rejectedCount += 1;
          continue;
        }
        if (quality.decision === 'quarantined') {
          if (!quality.record || !this.quarantine) {
            errors.push(createStructuredError({
              code: 'QUARANTINE_UNAVAILABLE',
              category: 'STORAGE_ERROR',
              message: 'Unable to store social quarantine candidate.',
              sourceId: input.adapter.id,
              retryable: true,
            }));
            continue;
          }
          try {
            const stored = await this.quarantine.store(quality.record, quality);
            if (stored.observationCount === 1) {
              quarantinedCount += 1;
            }
          } catch {
            errors.push(createStructuredError({
              code: 'QUARANTINE_WRITE_FAILED',
              category: 'STORAGE_ERROR',
              message: 'Unable to store social quarantine candidate.',
              sourceId: input.adapter.id,
              retryable: true,
            }));
          }
          continue;
        }
      }
      const normalized = normalizeAndValidateRecord(
        raw,
        input.adapter,
        input.collectedAt,
        input.urlPolicy,
      );
      if (!normalized.ok) {
        errors.push(normalized.error);
        continue;
      }
      validInputs.push(normalized.input);
      if (normalized.record.externalId !== null) {
        lastSeenExternalId = normalized.record.externalId;
      }
      if (
        normalized.record.publishedAt !== null &&
        (highWatermark === null ||
          Date.parse(normalized.record.publishedAt) > Date.parse(highWatermark))
      ) {
        highWatermark = normalized.record.publishedAt;
      }
    }

    if (errors.length > 0) {
      return {
        validCount: validInputs.length,
        invalidCount: errors.length + rejectedCount,
        rejectedCount,
        quarantinedCount,
        insertedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        failedCount: errors.length,
        checkpointCommitted: false,
        highWatermark: input.checkpoint.highWatermark,
        lastSeenExternalId: input.checkpoint.lastSeenExternalId,
        errors,
      };
    }

    const nextCheckpoint: CollectionCheckpoint = {
      ...input.checkpoint,
      highWatermark,
      lastSeenExternalId,
      lastSuccessfulCollectedAt: input.collectedAt,
    };

    const batchResult = await this.persistence.persistWithCheckpoint(
      validInputs,
      nextCheckpoint,
      input.ownershipGuard,
    );

    return {
      validCount: validInputs.length,
      invalidCount: rejectedCount,
      rejectedCount,
      quarantinedCount,
      insertedCount: batchResult.inserted,
      updatedCount: batchResult.updated,
      unchangedCount: batchResult.unchanged,
      failedCount: batchResult.failed,
      checkpointCommitted: batchResult.failed === 0,
      highWatermark,
      lastSeenExternalId,
      errors: batchResult.errors,
    };
  }
}
