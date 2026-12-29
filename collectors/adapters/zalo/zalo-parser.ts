import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  resolveSocialIdentityConfidence,
  socialRecordSchema,
  type SocialRecord,
} from '@/core/contracts';

export const ZALO_SOURCE_ID = 'zalo';
export const ZALO_WEB_ORIGIN = 'https://chat.zalo.me';

export interface ZaloSelectorConfig {
  readonly profile: string;
  readonly conversationHeader: string;
  readonly messageItem: string;
  readonly messageIdAttribute: string;
  readonly messageText: string;
  readonly timestampElement: string;
}

export interface ZaloRawGroupMessageInput {
  readonly externalMessageId: string | null;
  readonly groupId: string | null;
  readonly groupName: string | null;
  readonly content: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string | null;
  readonly replyToMessageId: string | null;
  readonly sharedLinks: readonly string[];
  readonly hasMedia: boolean;
}

export interface ZaloNormalizationOptions {
  readonly collectedAt: string;
  readonly selectorProfile: string;
}

export const isZaloWebUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && parsed.hostname === 'chat.zalo.me';
  } catch {
    return false;
  }
};

export const normalizeZaloGroupMessage = (
  input: ZaloRawGroupMessageInput,
  options: ZaloNormalizationOptions,
): SocialRecord | null => {
  const groupId = input.groupId?.trim() ?? '';
  const externalId = input.externalMessageId?.trim() ?? '';
  if (groupId.length === 0 || externalId.length === 0) {
    return null;
  }

  const confidence = resolveSocialIdentityConfidence({
    source: ZALO_SOURCE_ID,
    type: 'message',
    containerId: groupId,
    externalId,
    sourceUrl: null,
  });
  if (confidence !== 'high') {
    return null;
  }

  const content = input.content?.trim() || null;
  if (!content && !input.hasMedia && input.sharedLinks.length === 0) {
    return null;
  }

  const stableId = buildSocialStableKey({
    source: ZALO_SOURCE_ID,
    type: 'message',
    containerId: groupId,
    externalId,
    sourceUrl: null,
  });

  const normalizedReplyId = input.replyToMessageId?.trim() || null;
  const parentId = normalizedReplyId
    ? buildSocialStableKey({
        source: ZALO_SOURCE_ID,
        type: 'message',
        containerId: groupId,
        externalId: normalizedReplyId,
        sourceUrl: null,
      })
    : null;

  const safeLinks = input.sharedLinks.filter(
    (link) => link.startsWith('https://') || link.startsWith('http://'),
  );

  return socialRecordSchema.parse({
    id: stableId,
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: ZALO_SOURCE_ID,
    type: 'message',
    externalId,
    containerId: groupId,
    containerName: input.groupName?.trim() || null,
    content,
    parentId,
    rootId: normalizedReplyId ?? externalId,
    publishedAt: input.publishedAt,
    updatedAt: input.updatedAt,
    collectedAt: options.collectedAt,
    sourceUrl: null,
    collectionMethod: 'dom',
    identityConfidence: confidence,
    metadata: {
      containerType: 'group',
      sharedLinks: safeLinks,
      hasMedia: input.hasMedia,
      selectorProfile: options.selectorProfile,
      isMock: false,
    },
  });
};
