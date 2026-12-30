import { z } from 'zod';
import {
  authorizedSocialTargetSchema,
  socialCollectionMethodSchema,
  socialContainerTypeSchema,
} from '@/core/contracts';
import { structuredErrorSchema } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';

export const telegramMethodPreferenceSchema = z.enum([
  'hybrid',
  'official-api',
  'dom',
  'public-preview',
]);

export type TelegramMethodPreference = z.infer<
  typeof telegramMethodPreferenceSchema
>;

export const telegramApiConnectionStateSchema = z.enum([
  'not_configured',
  'connected',
  'invalid_token',
  'access_restricted',
  'rate_limited',
  'error',
]);

export type TelegramApiConnectionState = z.infer<
  typeof telegramApiConnectionStateSchema
>;

export const telegramStatusDataSchema = z
  .object({
    enabled: z.boolean(),
    methodPreference: telegramMethodPreferenceSchema,
    hasToken: z.boolean(),
    apiConnectionState: telegramApiConnectionStateSchema,
    botName: z.string().nullable(),
    botUsername: z.string().nullable(),
    targets: z.array(authorizedSocialTargetSchema),
    publicChannelUsernames: z.record(z.string(), z.string()).default({}),
    autoCommentChannels: z.array(z.string().regex(/^-[1-9]\d*$/)).default([]),
    recordCount: z.number().int().nonnegative(),
    verifiedRecordCount: z.number().int().nonnegative().default(0),
    verifiedPostCount: z.number().int().nonnegative().default(0),
    verifiedMessageCount: z.number().int().nonnegative().default(0),
    messageCount: z.number().int().nonnegative(),
    postCount: z.number().int().nonnegative(),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export type TelegramStatusData = z.infer<typeof telegramStatusDataSchema>;

export const telegramTestConnectionDataSchema = z
  .object({
    connected: z.boolean(),
    apiConnectionState: telegramApiConnectionStateSchema,
    botName: z.string().nullable(),
    botUsername: z.string().nullable(),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type TelegramTestConnectionData = z.infer<
  typeof telegramTestConnectionDataSchema
>;

export const telegramRunResultDataSchema = z
  .object({
    receivedCount: z.number().int().nonnegative(),
    acceptedCount: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    quarantinedCount: z.number().int().nonnegative(),
    fetchedUpdates: z.number().int().nonnegative(),
    skippedUpdates: z.number().int().nonnegative(),
    insertedCount: z.number().int().nonnegative(),
    updatedCount: z.number().int().nonnegative(),
    unchangedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    checkpointCommitted: z.boolean(),
    domScanRequested:z.boolean().optional(),
  })
  .strict();

export type TelegramRunResultData = z.infer<typeof telegramRunResultDataSchema>;

export const telegramRuntimeMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('telegram.get_status') }).strict(),
  z
    .object({
      type: z.literal('telegram.set_enabled'),
      payload: z.object({ enabled: z.boolean() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('telegram.set_method'),
      payload: z
        .object({ methodPreference: telegramMethodPreferenceSchema })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('telegram.save_token'),
      payload: z.object({ token: z.string().min(1) }).strict(),
    })
    .strict(),
  z.object({ type: z.literal('telegram.remove_token') }).strict(),
  z.object({ type: z.literal('telegram.test_connection') }).strict(),
  z
    .object({
      type: z.literal('telegram.upsert_target'),
      payload: z
        .object({
          containerId: z.string().min(1),
          containerType: socialContainerTypeSchema,
          displayName: z.string().min(1),
          enabled: z.boolean(),
          preferredMethod: socialCollectionMethodSchema,
          parentContainerId: z.string().min(1).optional(),
          parentExternalId: z.string().min(1).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('telegram.remove_target'),
      payload: z.object({ containerId: z.string().min(1) }).strict(),
    })
    .strict(),
  z.object({ type: z.literal('telegram.set_auto_comments'), payload: z.object({ containerId: z.string().regex(/^-[1-9]\d*$/), enabled: z.boolean() }).strict() }).strict(),
  z.object({ type: z.literal('telegram.run_now') }).strict(),
]);

export type TelegramRuntimeMessage = z.infer<
  typeof telegramRuntimeMessageSchema
>;

export const telegramConfigPersistedSchema = z
  .object({
    enabled: z.boolean(),
    methodPreference: telegramMethodPreferenceSchema,
    targets: z.array(authorizedSocialTargetSchema),
    publicChannelUsernames: z.record(z.string(), z.string()).default({}),
    autoCommentChannels: z.array(z.string().regex(/^-[1-9]\d*$/)).default([]),
    lastSuccessfulAt: isoUtcTimestampSchema.nullable(),
  })
  .strict();

export type TelegramConfigPersisted = z.infer<
  typeof telegramConfigPersistedSchema
>;
