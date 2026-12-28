import type { ContentType, FinancialRecord } from '@/core/contracts';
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

export interface SettingEntity {
  readonly key: string;
  readonly value: JsonValue;
  readonly updatedAt: string;
}
