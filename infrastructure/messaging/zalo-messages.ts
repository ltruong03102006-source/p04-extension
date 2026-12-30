import { z } from 'zod';
import { authorizedSocialTargetSchema } from '@/core/contracts';
import { structuredErrorSchema } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';

export const zaloStatusDataSchema = z
  .object({
    enabled: z.boolean(),
    officialApiStatus: z.literal('unavailable'),
    domParserStatus: z.literal('available'),
    targets: z.array(authorizedSocialTargetSchema),
    recordCount: z.number().int().nonnegative(),
    verifiedRecordCount: z.number().int().nonnegative().default(0),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export type ZaloStatusData = z.infer<typeof zaloStatusDataSchema>;

export const zaloConfigPersistedSchema = z
  .object({
    enabled: z.boolean(),
    targets: z.array(authorizedSocialTargetSchema),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
  })
  .strict();

export type ZaloConfigPersisted = z.infer<typeof zaloConfigPersistedSchema>;

export const zaloDiscoveredGroupsSchema=z.object({containerIds:z.array(z.string().regex(/^g\d+$/)).max(100)}).strict();
export type ZaloDiscoveredGroups=z.infer<typeof zaloDiscoveredGroupsSchema>;

export const zaloRuntimeMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('zalo.get_status') }).strict(),
  z.object({ type: z.literal('zalo.discover_groups') }).strict(),
  z
    .object({
      type: z.literal('zalo.set_enabled'),
      payload: z.object({ enabled: z.boolean() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('zalo.upsert_target'),
      payload: z
        .object({
          containerId: z.string().min(1),
          displayName: z.string().min(1),
          enabled: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('zalo.remove_target'),
      payload: z.object({ containerId: z.string().min(1) }).strict(),
    })
    .strict(),
]);

export type ZaloRuntimeMessage = z.infer<typeof zaloRuntimeMessageSchema>;
