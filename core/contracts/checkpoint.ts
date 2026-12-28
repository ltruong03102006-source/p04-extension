import { z } from 'zod';
import { isoUtcTimestampSchema } from '../validation/timestamp';
import { sourceIdSchema } from './content';

export const CHECKPOINT_SCHEMA_VERSION = 1;

export const collectionCheckpointSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    cursor: z.string().min(1).nullable(),
    highWatermark: isoUtcTimestampSchema.nullable(),
    lastSeenExternalId: z.string().min(1).nullable(),
    lastSuccessfulCollectedAt: isoUtcTimestampSchema.nullable(),
  })
  .strict();

export type CollectionCheckpoint = z.infer<typeof collectionCheckpointSchema>;
