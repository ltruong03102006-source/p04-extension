import { z } from 'zod';
import { structuredErrorSchema } from '@/core/errors';
import { collectionEventSchema } from '@/core/events';
import { isoUtcTimestampSchema } from '@/core/validation';

export const DELIVERY_BATCH_SCHEMA_VERSION = 1;

export const deliveryStatusSchema = z.enum([
  'pending',
  'processing',
  'delivered',
  'failed',
]);

export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

export const deliveryBatchSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    batchId: z.string().min(1),
    createdAt: isoUtcTimestampSchema,
    recordCount: z.number().int().nonnegative(),
    events: z.array(collectionEventSchema),
  })
  .strict()
  .superRefine((batch, context) => {
    if (batch.recordCount !== batch.events.length) {
      context.addIssue({
        code: 'custom',
        path: ['recordCount'],
        message: 'recordCount must equal events.length.',
      });
    }
  });

export type DeliveryBatch = z.infer<typeof deliveryBatchSchema>;

export const deliveryFailureSchema = z
  .object({
    eventId: z.string().min(1),
    error: structuredErrorSchema,
  })
  .strict();

export type DeliveryFailure = z.infer<typeof deliveryFailureSchema>;

export const deliveryResultSchema = z
  .object({
    sinkId: z.string().min(1),
    batchId: z.string().min(1),
    status: deliveryStatusSchema,
    acceptedEventIds: z.array(z.string().min(1)),
    rejectedEventIds: z.array(z.string().min(1)),
    retryableFailures: z.array(deliveryFailureSchema),
    nonRetryableFailures: z.array(deliveryFailureSchema),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type DeliveryResult = z.infer<typeof deliveryResultSchema>;

export const sinkDeliveryStateSchema = z
  .object({
    eventId: z.string().min(1),
    sinkId: z.string().min(1),
    status: deliveryStatusSchema,
    updatedAt: isoUtcTimestampSchema,
  })
  .strict();

export type SinkDeliveryState = z.infer<typeof sinkDeliveryStateSchema>;

export interface DeliveryContext {
  readonly signal?: AbortSignal;
}

export interface DataSink {
  readonly id: string;
  deliver(
    batch: DeliveryBatch,
    context?: DeliveryContext,
  ): Promise<DeliveryResult>;
}
