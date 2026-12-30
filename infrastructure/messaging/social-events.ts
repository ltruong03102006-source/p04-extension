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
