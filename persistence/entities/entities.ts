import type {
  CollectionMode,
  ContentType,
  FinancialRecord,
  SourceStatus,
} from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import type { IdentityKind } from '@/core/identity';
import type { JsonObject, JsonValue } from '@/core/validation';

export interface RecordEntity extends FinancialRecord {
  readonly identityScope: string | null;
}

export interface RecordIdentityEntity {
  readonly identityKey: string;
  readonly recordId: string;
  readonly sourceId: string;
  readonly contentType: ContentType;
  readonly identityScope: string | null;
  readonly identityKind: IdentityKind;
  readonly identityValue: string;
  readonly createdAt: string;
}

export interface RecordVersionEntity {
  readonly recordId: string;
  readonly version: number;
  readonly contentHash: string;
  readonly snapshot: FinancialRecord;
  readonly recordedAt: string;
}

export interface CheckpointEntity {
  readonly sourceId: string;
  readonly scopeId: string;
  readonly schemaVersion: number;
  readonly cursor: string | null;
  readonly highWatermark: string | null;
  readonly lastSeenExternalId: string | null;
  readonly lastSuccessfulCollectionAt: string | null;
  readonly updatedAt: string;
}

export interface SourceEntity {
  readonly sourceId: string;
  readonly enabled: boolean;
  readonly configuration: JsonObject;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SocialQuarantineEntity {
  readonly quarantineId: string;
  readonly sourceId: string;
  readonly scopeId: string;
  readonly collectionMethod: string;
  readonly candidateReference: string | null;
  readonly contentPreview: string | null;
  readonly reasons: readonly string[];
  readonly policyVersion: number;
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly observationCount: number;
  readonly reviewStatus: 'pending';
}

export interface SettingEntity {
  readonly key: string;
  readonly value: JsonValue;
  readonly updatedAt: string;
}

export interface SourceStateEntity {
  readonly sourceId: string;
  readonly scopeId: string;
  readonly enabled: boolean;
  readonly status: SourceStatus;
  readonly nextRunAt: string | null;
  readonly cooldownUntil: string | null;
  readonly lastRunAt: string | null;
  readonly lastSuccessfulRunAt: string | null;
  readonly retryAttempt: number;
  readonly consecutiveFailures: number;
  readonly leaseOwnerId: string | null;
  readonly leaseExpiresAt: string | null;
  readonly leaseGeneration: number;
  readonly continuationCursor: string | null;
  readonly catchUpIncomplete: boolean;
  readonly lastError: StructuredError | null;
  readonly updatedAt: string;
}

export interface CollectionRunMetricsEntity {
  readonly discoveredCount: number;
  readonly fetchedCount: number;
  readonly receivedCount?: number;
  readonly acceptedCount?: number;
  readonly rejectedCount?: number;
  readonly quarantinedCount?: number;
  readonly duplicateCount?: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly prefetchSkippedCount: number;
  readonly invalidCount: number;
  readonly failedCount: number;
  readonly requestCount: number;
  readonly retryCount: number;
  readonly durationMs: number;
  readonly checkpointCommitted: boolean;
  readonly catchUpIncomplete: boolean;
}

export type CollectionRunStatusEntity =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type CollectionRunTriggerEntity =
  | 'user_start'
  | 'user_resume'
  | 'manual_run'
  | 'scheduled_alarm'
  | 'browser_startup'
  | 'recovery'
  | 'social_event';

export interface CollectionRunEntity {
  readonly runId: string;
  readonly sourceId: string;
  readonly scopeId: string;
  readonly mode: CollectionMode;
  readonly trigger: CollectionRunTriggerEntity;
  readonly status: CollectionRunStatusEntity;
  readonly attempt: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly metrics: CollectionRunMetricsEntity;
  readonly error: StructuredError | null;
  readonly leaseGeneration: number;
}

export interface OutboxEventEntity {
  readonly eventId: string;
  readonly schemaVersion: number;
  readonly eventType: 'record.created' | 'record.updated';
  readonly recordId: string;
  readonly recordVersion: number;
  readonly sourceId: string;
  readonly contentType: ContentType;
  readonly occurredAt: string;
  readonly payload: FinancialRecord;
}

export type DeliveryStateStatusEntity =
  | 'pending'
  | 'processing'
  | 'delivered'
  | 'failed';

export interface DeliveryStateEntity {
  readonly eventId: string;
  readonly sinkId: string;
  readonly status: DeliveryStateStatusEntity;
  readonly batchId: string | null;
  readonly attempt: number;
  readonly nextRetryAt: string | null;
  readonly leaseOwnerId: string | null;
  readonly leaseExpiresAt: string | null;
  readonly lastError: StructuredError | null;
  readonly updatedAt: string;
}

export type ExportFormatEntity = 'json' | 'jsonl';
export type ExportModeEntity = 'incremental' | 'snapshot' | 'replay';

export interface ExportBatchEntity {
  readonly batchId: string;
  readonly sinkId: string;
  readonly format: ExportFormatEntity;
  readonly mode: ExportModeEntity;
  readonly status: DeliveryStateStatusEntity;
  readonly eventIds: readonly string[];
  readonly recordCount: number;
  readonly downloadId: number | null;
  readonly filename: string | null;
  readonly error: StructuredError | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}
