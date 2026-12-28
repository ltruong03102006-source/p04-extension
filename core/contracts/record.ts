import { z } from 'zod';
import { jsonObjectSchema, jsonValueSchema } from '../validation/json';
import {
  isoUtcTimestampSchema,
  safeHttpUrlSchema,
} from '../validation/timestamp';
import {
  collectionModeSchema,
  contentTypeSchema,
  sourceIdSchema,
} from './content';

export const RECORD_SCHEMA_VERSION = 1;

export const authorSchema = z
  .object({
    externalId: z.string().min(1).nullable(),
    displayName: z.string().min(1).nullable(),
    profileUrl: safeHttpUrlSchema.nullable(),
  })
  .strict();

export type Author = z.infer<typeof authorSchema>;

export const financialRecordSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    id: z.string().min(1),
    sourceId: sourceIdSchema,
    externalId: z.string().min(1).nullable(),
    type: contentTypeSchema,
    title: z.string().nullable(),
    content: z.string().nullable(),
    canonicalUrl: safeHttpUrlSchema.nullable(),
    author: authorSchema.nullable(),
    parentId: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    firstCollectedAt: isoUtcTimestampSchema,
    lastCollectedAt: isoUtcTimestampSchema,
    contentHash: z.string().min(1),
    version: z.number().int().positive(),
    metadata: jsonObjectSchema,
  })
  .strict();

export type FinancialRecord = z.infer<typeof financialRecordSchema>;

export const sourceItemReferenceSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    externalId: z.string().min(1).nullable(),
    type: contentTypeSchema,
    canonicalUrl: safeHttpUrlSchema.nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    revision: z.string().min(1).nullable(),
  })
  .strict();

export type SourceItemReference = z.infer<typeof sourceItemReferenceSchema>;

export const rawSourceRecordSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    collectedAt: isoUtcTimestampSchema,
    collectionMode: collectionModeSchema,
    reference: sourceItemReferenceSchema,
    rawPayload: jsonValueSchema,
  })
  .strict();

export type RawSourceRecord = z.infer<typeof rawSourceRecordSchema>;
