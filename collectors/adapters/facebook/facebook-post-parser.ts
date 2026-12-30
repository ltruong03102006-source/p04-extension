import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  resolveSocialIdentityConfidence,
  socialRecordSchema,
  type SocialCollectionMethod,
  type SocialRecord,
} from '@/core/contracts';

export const FACEBOOK_SOURCE_ID = 'facebook';
export const FACEBOOK_ORIGIN = 'https://www.facebook.com';

export interface FacebookSelectorConfig {
  readonly profile: string;
  readonly postContainer: string;
  readonly textContainer: string;
  readonly timestampElement: string;
  readonly permalinkElement: string;
}

export interface FacebookRawPostInput {
  readonly externalPostId: string | null;
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
  readonly containerName: string | null;
  readonly content: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string | null;
  readonly permalink: string | null;
  readonly reactionCount: number | null;
  readonly commentCount: number | null;
  readonly shareCount: number | null;
  readonly externalLinks: readonly string[];
  readonly hasMedia: boolean;
  readonly collectionMethod: SocialCollectionMethod;
}

export interface FacebookNormalizationOptions {
  readonly collectedAt: string;
  readonly selectorProfile: string;
}

export const isFacebookUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'www.facebook.com' ||
        parsed.hostname === 'facebook.com' ||
        parsed.hostname === 'm.facebook.com')
    );
  } catch {
    return false;
  }
};

export const extractFacebookPostIdFromUrl = (rawUrl: string): string | null => {
  if (!isFacebookUrl(rawUrl)) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    const storyFbid = parsed.searchParams.get('story_fbid')?.trim();
    if (storyFbid && /^\d+$/.test(storyFbid)) {
      return storyFbid;
    }
    const groupMatch = /\/groups\/[^/]+\/(?:posts|permalink)\/(\d+)/i.exec(
      parsed.pathname,
    );
    if (groupMatch?.[1]) {
      return groupMatch[1];
    }
    const pageMatch = /\/(?:posts|permalink)\/(?:pfbid[A-Za-z0-9]+|(\d+))/i.exec(
      parsed.pathname,
    );
    if (pageMatch?.[0]) {
      const pfbid = /pfbid[A-Za-z0-9]+/.exec(pageMatch[0]);
      if (pfbid?.[0]) {
        return pfbid[0];
      }
      if (pageMatch[1]) {
        return pageMatch[1];
      }
    }
    return null;
  } catch {
    return null;
  }
};

export const normalizeFacebookPost = (
  input: FacebookRawPostInput,
  options: FacebookNormalizationOptions,
): SocialRecord | null => {
  const containerId = input.containerId.trim();
  if (containerId.length === 0) {
    return null;
  }

  const safePermalink =
    input.permalink && isFacebookUrl(input.permalink) ? input.permalink : null;

  const resolvedExternalId =
    input.externalPostId && input.externalPostId.trim().length > 0
      ? input.externalPostId.trim()
      : safePermalink
        ? extractFacebookPostIdFromUrl(safePermalink)
        : null;

  const identityConfidence = resolveSocialIdentityConfidence({
    source: FACEBOOK_SOURCE_ID,
    type: 'post',
    containerId,
    externalId: resolvedExternalId,
    sourceUrl: safePermalink,
  });

  if (identityConfidence === 'low' || !resolvedExternalId) {
    return null;
  }

  const stableId = buildSocialStableKey({
    source: FACEBOOK_SOURCE_ID,
    type: 'post',
    containerId,
    externalId: resolvedExternalId,
    sourceUrl: safePermalink,
  });

  const safeLinks = input.externalLinks.filter(
    (link) => link.startsWith('https://') || link.startsWith('http://'),
  );

  return socialRecordSchema.parse({
    id: stableId,
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: FACEBOOK_SOURCE_ID,
    type: 'post',
    externalId: resolvedExternalId,
    containerId,
    containerName: input.containerName?.trim() || null,
    content: input.content?.trim() || null,
    parentId: null,
    rootId: resolvedExternalId,
    publishedAt: input.publishedAt,
    updatedAt: input.updatedAt,
    collectedAt: options.collectedAt,
    sourceUrl: safePermalink,
    collectionMethod: input.collectionMethod,
    identityConfidence,
    metadata: {
      containerType: input.containerType,
      reactionCount: input.reactionCount,
      commentCount: input.commentCount,
      shareCount: input.shareCount,
      externalLinks: safeLinks,
      hasMedia: input.hasMedia,
      selectorProfile: options.selectorProfile,
      isMock: false,
    },
  });
};
