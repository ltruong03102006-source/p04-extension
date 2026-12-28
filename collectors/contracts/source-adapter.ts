import { z } from 'zod';
import {
  collectionStrategySchema,
  contentTypeSchema,
  sourceIdSchema,
  sourceStatusSchema,
  type CollectionCheckpoint,
  type CollectionMode,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
  type SourceStatus,
} from '@/core/contracts';
import { isoUtcTimestampSchema } from '@/core/validation';

export const sourceCapabilitiesSchema = z
  .object({
    strategies: z.array(collectionStrategySchema).min(1),
    contentTypes: z.array(contentTypeSchema).min(1),
    supportsInitial: z.boolean(),
    supportsIncremental: z.boolean(),
    supportsCatchUp: z.boolean(),
    supportsPagination: z.boolean(),
    supportsDiscovery: z.boolean(),
    supportsDetailFetch: z.boolean(),
  })
  .strict();

export type SourceCapabilities = z.infer<typeof sourceCapabilitiesSchema>;

export const sourceHealthSchema = z
  .object({
    status: sourceStatusSchema,
    checkedAt: isoUtcTimestampSchema,
    message: z.string().nullable(),
  })
  .strict();

export type SourceHealth = z.infer<typeof sourceHealthSchema>;

export const sourceDescriptorSchema = z
  .object({
    id: sourceIdSchema,
    name: z.string().min(1),
    capabilities: sourceCapabilitiesSchema,
    status: sourceStatusSchema,
    healthMessage: z.string().nullable(),
  })
  .strict();

export type SourceDescriptor = z.infer<typeof sourceDescriptorSchema>;

export interface CollectionContext {
  readonly scopeId: string;
  readonly checkpoint: CollectionCheckpoint | null;
  readonly cursor: string | null;
  readonly limit: number | null;
  readonly mode: CollectionMode;
  readonly signal: AbortSignal;
}

export interface CollectionPageResult {
  readonly rawRecords: readonly RawSourceRecord[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly capabilities: SourceCapabilities;
  getHealth(): Promise<SourceHealth>;
  collect(context: CollectionContext): Promise<CollectionPageResult>;
  normalize(rawRecord: RawSourceRecord): FinancialRecord;
}

export interface DiscoverableSourceAdapter extends SourceAdapter {
  discover(context: CollectionContext): Promise<readonly SourceItemReference[]>;
}

export interface DetailFetchableSourceAdapter extends SourceAdapter {
  fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord>;
}

export type SourceStatusSnapshot = {
  readonly sourceId: string;
  readonly status: SourceStatus;
};
