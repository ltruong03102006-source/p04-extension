import { z } from 'zod';
import { financialRecordSchema } from '../contracts/record';
import { isoUtcTimestampSchema } from '../validation/timestamp';

export const COLLECTION_EVENT_SCHEMA_VERSION = 1;

export const collectionEventTypeSchema = z.enum([
  'record.created',
  'record.updated',
]);

export type CollectionEventType = z.infer<typeof collectionEventTypeSchema>;

export const collectionEventSchema = z
  .object({
    eventId: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    eventType: collectionEventTypeSchema,
    recordId: z.string().min(1),
    recordVersion: z.number().int().positive(),
    occurredAt: isoUtcTimestampSchema,
    payload: financialRecordSchema,
  })
  .strict()
  .superRefine((event, context) => {
    if (event.recordId !== event.payload.id) {
      context.addIssue({
        code: 'custom',
        path: ['recordId'],
        message: 'recordId must match payload.id.',
      });
    }
    if (event.recordVersion !== event.payload.version) {
      context.addIssue({
        code: 'custom',
        path: ['recordVersion'],
        message: 'recordVersion must match payload.version.',
      });
    }
  });

export type CollectionEvent = z.infer<typeof collectionEventSchema>;

export const createDeterministicEventId = (
  recordId: string,
  recordVersion: number,
): string => `evt_v1_${recordId}_v${recordVersion}`;

export const createCollectionEvent = (input: {
  readonly eventType: CollectionEventType;
  readonly recordId: string;
  readonly recordVersion: number;
  readonly occurredAt: string;
  readonly payload: CollectionEvent['payload'];
}): CollectionEvent =>
  collectionEventSchema.parse({
    eventId: createDeterministicEventId(input.recordId, input.recordVersion),
    schemaVersion: COLLECTION_EVENT_SCHEMA_VERSION,
    eventType: input.eventType,
    recordId: input.recordId,
    recordVersion: input.recordVersion,
    occurredAt: input.occurredAt,
    payload: input.payload,
  });
