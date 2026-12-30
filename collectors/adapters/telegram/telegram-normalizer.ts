import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  socialRecordSchema,
  type SocialRecord,
  type SocialRecordType,
} from '@/core/contracts';
import type {
  TelegramMessage,
  TelegramUpdate,
} from './telegram-bot-client';

const unixSecondsToIsoUtc = (seconds: number): string =>
  new Date(seconds * 1000).toISOString();

const extractMessageFromUpdate = (
  update: TelegramUpdate,
): {
  readonly message: TelegramMessage;
  readonly recordType: SocialRecordType;
  readonly isEdited: boolean;
} | null => {
  if (update.channel_post) {
    return {
      message: update.channel_post,
      recordType: 'post',
      isEdited: false,
    };
  }
  if (update.edited_channel_post) {
    return {
      message: update.edited_channel_post,
      recordType: 'post',
      isEdited: true,
    };
  }
  if (update.message) {
    return {
      message: update.message,
      recordType: 'message',
      isEdited: false,
    };
  }
  if (update.edited_message) {
    return {
      message: update.edited_message,
      recordType: 'message',
      isEdited: true,
    };
  }
  return null;
};

export const normalizeTelegramUpdate = (
  update: TelegramUpdate,
  collectedAt: string,
): SocialRecord | null => {
  const extracted = extractMessageFromUpdate(update);
  if (!extracted) {
    return null;
  }

  const { message, recordType, isEdited } = extracted;
  if (message.chat.type === 'private' || !Number.isSafeInteger(message.message_id) || message.message_id <= 0 || !Number.isSafeInteger(message.chat.id) || message.chat.id >= 0) {
    return null;
  }

  const containerId = String(message.chat.id);
  const externalId = String(message.message_id);
  const stableId = buildSocialStableKey({
    source: 'telegram',
    type: recordType,
    containerId,
    externalId,
    sourceUrl: null,
  });

  const parentId = message.reply_to_message
    ? buildSocialStableKey({
        source: 'telegram',
        type: recordType,
        containerId,
        externalId: String(message.reply_to_message.message_id),
        sourceUrl: null,
      })
    : null;

  const rootId = String(
    message.message_thread_id ??
      message.reply_to_message?.message_id ??
      message.message_id,
  );

  const hasMedia =
    (Array.isArray(message.photo) && message.photo.length > 0) ||
    message.video !== undefined ||
    message.document !== undefined;

  const content = message.text ?? message.caption ?? null;

  return socialRecordSchema.parse({
    id: stableId,
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: 'telegram',
    type: recordType,
    externalId,
    containerId,
    containerName: message.chat.title?.trim() || null,
    content,
    parentId,
    rootId,
    publishedAt: unixSecondsToIsoUtc(message.date),
    updatedAt:
      message.edit_date !== undefined
        ? unixSecondsToIsoUtc(message.edit_date)
        : null,
    collectedAt,
    sourceUrl: null,
    collectionMethod: 'official-api',
    identityConfidence: 'high',
    metadata: {
      updateId: update.update_id,
      chatType: message.chat.type,
      messageThreadId: message.message_thread_id ?? null,
      isEdited: isEdited || message.edit_date !== undefined,
      hasMedia,
      forwardOriginType: message.forward_origin?.type ?? null,
      isMock: false,
    },
  });
};
