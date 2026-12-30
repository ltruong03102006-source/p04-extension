import { z } from 'zod';
import {
  authorizedSocialTargetSchema,
  socialContainerTypeSchema,
} from '@/core/contracts';
import { structuredErrorSchema } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';

export const facebookStatusDataSchema = z
  .object({
    enabled: z.boolean(),
    officialApiStatus: z.literal('unavailable'),
    targets: z.array(authorizedSocialTargetSchema),
    recordCount: z.number().int().nonnegative(),
    verifiedRecordCount: z.number().int().nonnegative().default(0),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export type FacebookStatusData = z.infer<typeof facebookStatusDataSchema>;

export const facebookConfigPersistedSchema = z
  .object({
    enabled: z.boolean(),
    targets: z.array(authorizedSocialTargetSchema),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
  })
  .strict();

export type FacebookConfigPersisted = z.infer<
  typeof facebookConfigPersistedSchema
>;

export const facebookRuntimeMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('facebook.get_status') }).strict(),
  z
    .object({
      type: z.literal('facebook.set_enabled'),
      payload: z.object({ enabled: z.boolean() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('facebook.upsert_target'),
      payload: z
        .object({
          containerId: z.string().min(1),
          containerType: socialContainerTypeSchema,
          displayName: z.string().min(1),
          enabled: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('facebook.remove_target'),
      payload: z.object({ containerId: z.string().min(1) }).strict(),
    })
    .strict(),
]);

export type FacebookRuntimeMessage = z.infer<
  typeof facebookRuntimeMessageSchema
>;
