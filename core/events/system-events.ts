import { z } from 'zod';
import {
  collectionModeSchema,
  sourceIdSchema,
  sourceStatusSchema,
} from '../contracts/content';
import { structuredErrorSchema } from '../errors/app-error';
import { isoUtcTimestampSchema } from '../validation/timestamp';

const baseEventFields = {
  occurredAt: isoUtcTimestampSchema,
};

export const systemEventSchema = z.discriminatedUnion('eventType', [
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('collection.started'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          scopeId: z.string().min(1),
          mode: collectionModeSchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('collection.completed'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          scopeId: z.string().min(1),
          mode: collectionModeSchema,
          recordCount: z.number().int().nonnegative(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('collection.failed'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          scopeId: z.string().min(1),
          error: structuredErrorSchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('collection.paused'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          scopeId: z.string().min(1),
          reason: z.string().min(1),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('source.status_changed'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          previousStatus: sourceStatusSchema,
          nextStatus: sourceStatusSchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('record.discovered'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          scopeId: z.string().min(1),
          externalId: z.string().min(1).nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('record.created'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          recordId: z.string().min(1),
          version: z.number().int().positive(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('record.updated'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          recordId: z.string().min(1),
          version: z.number().int().positive(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('record.skipped'),
      payload: z
        .object({
          sourceId: sourceIdSchema,
          externalId: z.string().min(1).nullable(),
          reason: z.enum(['duplicate', 'unchanged', 'invalid']),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('delivery.completed'),
      payload: z
        .object({
          sinkId: z.string().min(1),
          batchId: z.string().min(1),
          acceptedCount: z.number().int().nonnegative(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...baseEventFields,
      eventType: z.literal('delivery.failed'),
      payload: z
        .object({
          sinkId: z.string().min(1),
          batchId: z.string().min(1),
          error: structuredErrorSchema,
        })
        .strict(),
    })
    .strict(),
]);

export type SystemEvent = z.infer<typeof systemEventSchema>;
export type SystemEventType = SystemEvent['eventType'];
