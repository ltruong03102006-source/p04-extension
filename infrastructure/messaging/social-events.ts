import { z } from 'zod';
import {
  socialRecordSchema,
  socialSourceIdSchema,
} from '@/core/contracts';
import { isoUtcTimestampSchema, safeHttpUrlSchema } from '@/core/validation';

export const SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE = 25;

export const socialDomEventMessageSchema = z
  .object({
    type: z.literal('social.dom_events'),
    payload: z
      .object({
        source: socialSourceIdSchema,
        containerId: z.string().min(1),
        pageUrl: safeHttpUrlSchema,
        capturedAt: isoUtcTimestampSchema,
        events: z
          .array(socialRecordSchema)
          .min(1)
          .max(SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE),
      })
      .strict(),
  })
  .strict();

export type SocialDomEventMessage = z.infer<typeof socialDomEventMessageSchema>;

export const telegramScopeRequestSchema=z.object({type:z.literal('social.telegram_scope'),pageUrl:safeHttpUrlSchema}).strict();
export const telegramScopeResponseSchema=z.object({ok:z.literal(true),scope:z.discriminatedUnion('containerType',[
  z.object({containerId:z.string().min(1),containerType:z.literal('group'),displayName:z.string().min(1)}).strict(),
  z.object({containerId:z.string().min(1),containerType:z.literal('channel'),displayName:z.string().min(1),autoComments:z.boolean().optional()}).strict(),
  z.object({containerId:z.string().min(1),containerType:z.literal('thread'),parentContainerId:z.string().min(1),parentExternalId:z.string().min(1),displayName:z.string().min(1)}).strict(),
])}).strict();
export type TelegramDomScope=z.infer<typeof telegramScopeResponseSchema>['scope'];
export const telegramAutoDiscussionRequestSchema = z.discriminatedUnion('type', [
  z.object({type:z.literal('social.telegram_auto_begin'),pageUrl:safeHttpUrlSchema,postId:z.string().regex(/^[1-9]\d*$/)}).strict(),
  z.object({type:z.literal('social.telegram_auto_finish'),pageUrl:safeHttpUrlSchema,token:z.string().uuid(),listKey:z.string().regex(/^-[1-9]\d*_[1-9]\d*_thread$/)}).strict(),
]);
export const telegramAutoDiscussionBeginResponseSchema=z.object({ok:z.literal(true),token:z.string().uuid()}).strict();

export const facebookScopeRequestSchema=z.object({type:z.literal('social.facebook_scope'),pageUrl:safeHttpUrlSchema}).strict();
export const facebookScopeResponseSchema=z.object({ok:z.literal(true),scope:z.object({status:z.literal('verified'),containerId:z.string().min(1),containerType:z.enum(['group','page']),displayName:z.string().min(1)}).strict()}).strict();
export const zaloScopeRequestSchema=z.object({type:z.literal('social.zalo_scope'),pageUrl:safeHttpUrlSchema,containerId:z.string().regex(/^g\d+$/)}).strict();
export const zaloScopeResponseSchema=z.object({ok:z.literal(true),scope:z.object({containerId:z.string().regex(/^g\d+$/),displayName:z.string().min(1)}).strict()}).strict();
export const zaloProbeRequestSchema=z.object({type:z.literal('social.zalo_probe')}).strict();
export const zaloProbeResponseSchema=z.object({ok:z.literal(true),containerId:z.string().regex(/^g\d+$/)}).strict();

export const socialScanRequestedMessageSchema = z
  .object({
    type: z.literal('social.scan_requested'),
    source: socialSourceIdSchema,
    containerIds: z.array(z.string().min(1)).min(1).max(100),
  })
  .strict();

export const socialDomEventAckSchema = z
  .object({
    receivedCount: z.number().int().nonnegative(),
    acceptedCount: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    quarantinedCount: z.number().int().nonnegative(),
    duplicateCount: z.number().int().nonnegative(),
    insertedCount: z.number().int().nonnegative(),
    updatedCount: z.number().int().nonnegative(),
    unchangedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .strict();

export type SocialDomEventAck = z.infer<typeof socialDomEventAckSchema>;
