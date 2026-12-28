import { z } from 'zod';
import {
  collectionStatusSchema,
  financialRecordSchema,
  sourceIdSchema,
} from '@/core/contracts';
import { structuredErrorSchema, type StructuredError } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';
import { sourceDescriptorSchema } from '@/collectors/contracts';

export const getSystemStatusRequestSchema = z
  .object({
    type: z.literal('system.get_status'),
  })
  .strict();

export const listSourcesRequestSchema = z
  .object({
    type: z.literal('sources.list'),
  })
  .strict();

export const runMockCollectionRequestSchema = z
  .object({
    type: z.literal('collection.mock_run'),
    payload: z
      .object({
        limit: z.number().int().positive().max(100).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const runtimeMessageSchema = z.discriminatedUnion('type', [
  getSystemStatusRequestSchema,
  listSourcesRequestSchema,
  runMockCollectionRequestSchema,
]);

export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;
export type RuntimeMessageType = RuntimeMessage['type'];

export const systemStatusDataSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    environment: z.literal('local'),
    collectionMode: z.literal('mock'),
    status: collectionStatusSchema,
    registeredSourceCount: z.number().int().nonnegative(),
    checkedAt: isoUtcTimestampSchema,
  })
  .strict();

export type SystemStatusData = z.infer<typeof systemStatusDataSchema>;

export const listSourcesDataSchema = z
  .object({
    sources: z.array(sourceDescriptorSchema),
  })
  .strict();

export type ListSourcesData = z.infer<typeof listSourcesDataSchema>;

export const mockCollectionDataSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    collectedAt: isoUtcTimestampSchema,
    isMock: z.literal(true),
    count: z.number().int().nonnegative(),
    records: z.array(financialRecordSchema),
  })
  .strict();

export type MockCollectionData = z.infer<typeof mockCollectionDataSchema>;

export const createSuccessResponseSchema = <T extends z.ZodType>(
  dataSchema: T,
) =>
  z
    .object({
      ok: z.literal(true),
      data: dataSchema,
    })
    .strict();

export const errorResponseSchema = z
  .object({
    ok: z.literal(false),
    error: structuredErrorSchema,
  })
  .strict();

export type MessageErrorResponse = z.infer<typeof errorResponseSchema>;

export type MessageResponse<T> =
  | { readonly ok: true; readonly data: T }
  | MessageErrorResponse;

export const createSuccessResponse = <T>(data: T): MessageResponse<T> => ({
  ok: true,
  data,
});

export const createErrorResponse = (
  error: StructuredError,
): MessageErrorResponse => ({
  ok: false,
  error,
});

export interface MessageSenderInfo {
  readonly id?: string | undefined;
  readonly url?: string | undefined;
  readonly tab?: { readonly id?: number | undefined } | undefined;
}

export const isTrustedExtensionSender = (
  sender: MessageSenderInfo,
  expectedExtensionId: string | undefined,
): boolean => {
  if (!expectedExtensionId) {
    return false;
  }
  if (sender.id !== expectedExtensionId) {
    return false;
  }
  if (sender.tab !== undefined) {
    if (!sender.url) {
      return false;
    }
    return sender.url.startsWith(`chrome-extension://${expectedExtensionId}/`);
  }
  return true;
};
