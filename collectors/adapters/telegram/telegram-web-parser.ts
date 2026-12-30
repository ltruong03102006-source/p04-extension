import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  resolveSocialIdentityConfidence,
  socialRecordSchema,
  type SocialRecord,
  type SocialRecordType,
} from '@/core/contracts';

export const TELEGRAM_WEB_A_VERIFIED_TEXT_SELECTOR =
  'span.message-text-content';

export const TELEGRAM_WEB_A_VERIFIED_SELECTORS = {
  item: 'div.message-list-item',
  actionMessage: 'ActionMessage',
  messageIdAttribute: 'data-message-id',
  wrapper: 'div.message-content-wrapper',
  content: 'div.message-content',
  text: 'span.message-text-content',
  meta: 'span.MessageMeta',
  time: 'span.message-time',
  views: 'span.message-views',
  signature: 'span.message-signature',
  commentButton: 'div.CommentButton',
  reactionButton: 'button.message-reaction',
} as const;

export type TelegramWebChatType = 'group' | 'supergroup' | 'channel';

export interface TelegramWebSelectorConfig {
  readonly profile: string;
  readonly messageAttribute: string;
  readonly replyAttribute: string;
  readonly timestampAttribute: string;
  readonly editedAttribute: string;
}

export interface TelegramWebRawDomItem {
  readonly externalId: string | null;
  readonly webChatId: string;
  readonly containerName: string | null;
  readonly chatType: TelegramWebChatType;
  readonly isComment?: boolean;
  readonly threadId?: string | null;
  readonly text: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string | null;
  readonly replyToMessageId: string | null;
  readonly hasMedia: boolean;
  readonly isEdited: boolean;
  readonly sourceUrl: string | null;
}

export interface TelegramWebNormalizationOptions {
  readonly collectedAt: string;
  readonly verifiedChatIdMap?: Readonly<Record<string, string>>;
  readonly selectorProfile: string;
  readonly discussion?: { readonly containerId: string; readonly parentContainerId: string; readonly parentExternalId: string };
}

export const resolveCanonicalTelegramChatId = (
  webChatId: string,
  verifiedChatIdMap?: Readonly<Record<string, string>>,
): { readonly containerId: string; readonly verifiedMapping: boolean } => {
  const trimmed = webChatId.trim();
  const mapped = verifiedChatIdMap?.[trimmed];
  if (mapped && mapped.trim().length > 0) {
    return {
      containerId: mapped.trim(),
      verifiedMapping: true,
    };
  }
  return {
    containerId: trimmed,
    verifiedMapping: false,
  };
};

export const normalizeTelegramWebItem = (
  item: TelegramWebRawDomItem,
  options: TelegramWebNormalizationOptions,
): SocialRecord | null => {
  const webChatId = item.webChatId.trim();
  if (webChatId.length === 0) {
    return null;
  }

  const recordType: SocialRecordType = item.isComment
    ? 'comment'
    : item.chatType === 'channel'
      ? 'post'
      : 'message';

  const discussion = options.discussion;
  if (discussion && (!item.isComment || !item.threadId || discussion.containerId !== webChatId + '_' + item.threadId || item.externalId === item.threadId)) return null;
  const { containerId, verifiedMapping } = resolveCanonicalTelegramChatId(
    webChatId,
    discussion ? { [webChatId]: discussion.containerId } : options.verifiedChatIdMap,
  );

  const normalizedExternalId =
    item.externalId && item.externalId.trim().length > 0
      ? item.externalId.trim()
      : null;

  const identityConfidence = resolveSocialIdentityConfidence({
    source: 'telegram',
    type: recordType,
    containerId,
    externalId: normalizedExternalId,
    sourceUrl: item.sourceUrl,
  });

  if (identityConfidence === 'low') {
    return null;
  }

  const stableId = buildSocialStableKey({
    source: 'telegram',
    type: recordType,
    containerId,
    externalId: normalizedExternalId,
    sourceUrl: item.sourceUrl,
  });

  const normalizedThreadId =
    item.threadId && item.threadId.trim().length > 0
      ? item.threadId.trim()
      : null;

  const parentId =
    discussion ? buildSocialStableKey({source:'telegram',type:'post',containerId:discussion.parentContainerId,externalId:discussion.parentExternalId,sourceUrl:null}) :
    item.replyToMessageId && item.replyToMessageId.trim().length > 0
      ? buildSocialStableKey({
          source: 'telegram',
          type: recordType,
          containerId,
          externalId: item.replyToMessageId.trim(),
          sourceUrl: null,
        })
      : item.isComment && normalizedThreadId
        ? buildSocialStableKey({
            source: 'telegram',
            type: 'post',
            containerId,
            externalId: normalizedThreadId,
            sourceUrl: null,
          })
        : null;

  const rootId =
    discussion?.parentExternalId ?? normalizedThreadId ??
    (item.replyToMessageId && item.replyToMessageId.trim().length > 0
      ? item.replyToMessageId.trim()
      : normalizedExternalId);

  const safeSourceUrl =
    item.sourceUrl &&
    (item.sourceUrl.startsWith('https://web.telegram.org/') ||
      item.sourceUrl.startsWith('https://t.me/'))
      ? item.sourceUrl
      : null;

  return socialRecordSchema.parse({
    id: stableId,
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: 'telegram',
    type: recordType,
    externalId: normalizedExternalId,
    containerId,
    containerName: item.containerName?.trim() || null,
    content: item.text?.trim() || null,
    parentId,
    rootId,
    publishedAt: item.publishedAt,
    updatedAt: item.updatedAt,
    collectedAt: options.collectedAt,
    sourceUrl: safeSourceUrl,
    collectionMethod: 'dom',
    identityConfidence,
    metadata: {
      chatType: item.chatType,
      isComment: item.isComment ?? false,
      threadId: normalizedThreadId,
      ...(discussion ? { relatedContainerId: discussion.parentContainerId, relatedPostId:discussion.parentExternalId, discussionPeerId:webChatId, commentKind:'article_comment' } : {}),
      isEdited: item.isEdited,
      hasMedia: item.hasMedia,
      selectorProfile: options.selectorProfile,
      verifiedChatIdMapping: verifiedMapping,
      isMock: false,
    },
  });
};
