import {
  SOCIAL_RECORD_SCHEMA_VERSION,
  buildSocialStableKey,
  socialRecordSchema,
  type SocialRecord,
} from '@/core/contracts';
import {
  extractFacebookPostIdFromUrl,
  isFacebookUrl,
  normalizeFacebookPost,
} from './facebook-post-parser';

export const FACEBOOK_VERIFIED_CONTENT_SELECTORS = [
  '[data-ad-preview="message"]',
  '[data-ad-comet-preview="message"]',
] as const;

export const FACEBOOK_VIRTUALIZED_ATTR = 'data-virtualized';

export const FACEBOOK_COMMENT_QUERY_KEYS = [
  'comment_id',
  'reply_comment_id',
] as const;

export type FacebookIdentityResolution =
  | {
      readonly status: 'resolved';
      readonly postId: string;
      readonly permalink: string;
    }
  | {
      readonly status: 'unresolved';
      readonly reason: 'no_links' | 'comment_only' | 'missing_post_id' | 'ambiguous';
    };

export const dedupeElementsByIdentity = <T>(
  elements: readonly T[],
): readonly T[] => {
  const unique: T[] = [];
  const seen = new Set<T>();
  for (const el of elements) {
    if (!seen.has(el)) {
      seen.add(el);
      unique.push(el);
    }
  }
  return unique;
};

export const isCommentPermalink = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return FACEBOOK_COMMENT_QUERY_KEYS.some((key) =>
      parsed.searchParams.has(key),
    );
  } catch {
    return false;
  }
};

export const resolveFacebookPostIdentityFromLinks = (
  links: readonly string[],
): FacebookIdentityResolution => {
  if (links.length === 0) {
    return { status: 'unresolved', reason: 'no_links' };
  }

  let sawCommentLink = false;
  const candidates = new Map<string, string>();
  const commentPostCandidates = new Map<string, string>();

  for (const rawLink of links) {
    if (!isFacebookUrl(rawLink)) {
      continue;
    }
    const cleanUrl = rawLink.split('?')[0] ?? rawLink;
    const postId = extractFacebookPostIdFromUrl(cleanUrl);
    if (isCommentPermalink(rawLink)) {
      sawCommentLink = true;
      if (postId && !commentPostCandidates.has(postId)) {
        commentPostCandidates.set(postId, cleanUrl);
      }
      continue;
    }
    if (postId && !candidates.has(postId)) {
      candidates.set(postId, cleanUrl);
    }
  }

  const effective =
    candidates.size > 0 ? candidates : commentPostCandidates;

  if (effective.size === 0) {
    return {
      status: 'unresolved',
      reason: sawCommentLink ? 'comment_only' : 'missing_post_id',
    };
  }
  if (effective.size > 1) {
    return { status: 'unresolved', reason: 'ambiguous' };
  }

  const first = effective.entries().next().value;
  if (!first) {
    return { status: 'unresolved', reason: 'missing_post_id' };
  }
  return {
    status: 'resolved',
    postId: first[0],
    permalink: first[1],
  };
};

export interface FacebookDomCandidateInput {
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
  readonly containerName: string | null;
  readonly contentText: string | null;
  readonly candidateLinks: readonly string[];
  readonly messageElementCount: number;
  readonly isPlaceholder: boolean;
  readonly isVirtualizedBoundary: boolean;
  readonly hasMedia: boolean;
  readonly collectedAt: string;
}

export type FacebookDomParseResult =
  | {
      readonly status: 'parsed';
      readonly record: SocialRecord;
    }
  | {
      readonly status: 'skipped';
      readonly reason:
        | 'placeholder'
        | 'missing_content'
        | 'ambiguous_container'
        | 'unresolved_identity';
      readonly identityReason?:
        | 'no_links'
        | 'comment_only'
        | 'missing_post_id'
        | 'ambiguous';
    };

export const parseFacebookDomCandidate = (
  input: FacebookDomCandidateInput,
): FacebookDomParseResult => {
  if (input.isPlaceholder) {
    return { status: 'skipped', reason: 'placeholder' };
  }
  if (input.messageElementCount !== 1) {
    return { status: 'skipped', reason: 'ambiguous_container' };
  }
  const content = input.contentText?.trim() ?? '';
  if (content.length === 0) {
    return { status: 'skipped', reason: 'missing_content' };
  }

  const identity = resolveFacebookPostIdentityFromLinks(input.candidateLinks);
  if (identity.status === 'unresolved') {
    return {
      status: 'skipped',
      reason: 'unresolved_identity',
      identityReason: identity.reason,
    };
  }

  const record = normalizeFacebookPost(
    {
      externalPostId: identity.postId,
      containerId: input.containerId,
      containerType: input.containerType,
      containerName: input.containerName,
      content,
      publishedAt: null,
      updatedAt: null,
      permalink: identity.permalink,
      reactionCount: null,
      commentCount: null,
      shareCount: null,
      externalLinks: [],
      hasMedia: input.hasMedia,
      collectionMethod: 'dom',
    },
    {
      collectedAt: input.collectedAt,
      selectorProfile: 'facebook-dom-verified-content',
    },
  );

  if (!record) {
    return {
      status: 'skipped',
      reason: 'unresolved_identity',
      identityReason: 'missing_post_id',
    };
  }

  return {
    status: 'parsed',
    record: {
      ...record,
      metadata: {
        ...record.metadata,
        virtualizedBoundary: input.isVirtualizedBoundary,
        timestampVerified: false,
      },
    },
  };
};

export interface FacebookDomCommentInput {
  readonly containerId: string;
  readonly containerName: string | null;
  readonly commentPermalink: string;
  readonly contentText: string | null;
  readonly ariaLabel: string | null;
  readonly collectedAt: string;
}

export const parseFacebookDomComment = (
  input: FacebookDomCommentInput,
): SocialRecord | null => {
  const containerId = input.containerId.trim();
  const content = input.contentText?.trim() ?? '';
  if (containerId.length === 0 || content.length === 0) {
    return null;
  }
  if (!isFacebookUrl(input.commentPermalink)) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.commentPermalink);
  } catch {
    return null;
  }

  const rootCommentId = parsedUrl.searchParams.get('comment_id')?.trim() || null;
  const replyCommentId =
    parsedUrl.searchParams.get('reply_comment_id')?.trim() || null;
  const externalId = replyCommentId ?? rootCommentId;
  if (!externalId) {
    return null;
  }

  const cleanPostUrl = input.commentPermalink.split('?')[0] ?? input.commentPermalink;
  const parentPostId = extractFacebookPostIdFromUrl(cleanPostUrl);
  const isReply = replyCommentId !== null && rootCommentId !== null;
  const parentId = isReply
    ? buildSocialStableKey({
        source: 'facebook',
        type: 'comment',
        containerId,
        externalId: rootCommentId,
        sourceUrl: null,
      })
    : parentPostId
      ? buildSocialStableKey({
          source: 'facebook',
          type: 'post',
          containerId,
          externalId: parentPostId,
          sourceUrl: null,
        })
      : null;

  const stableId = buildSocialStableKey({
    source: 'facebook',
    type: 'comment',
    containerId,
    externalId,
    sourceUrl: null,
  });

  return socialRecordSchema.parse({
    id: stableId,
    schemaVersion: SOCIAL_RECORD_SCHEMA_VERSION,
    source: 'facebook',
    type: 'comment',
    externalId,
    containerId,
    containerName: input.containerName?.trim() || null,
    content,
    parentId,
    rootId: parentPostId ?? rootCommentId ?? externalId,
    publishedAt: null,
    updatedAt: null,
    collectedAt: input.collectedAt,
    sourceUrl: cleanPostUrl,
    collectionMethod: 'dom',
    identityConfidence: 'high',
    metadata: {
      isReply,
      parentPostId,
      rootCommentId,
      replyCommentId,
      ariaLabel: input.ariaLabel?.trim() || null,
      timestampVerified: false,
      isMock: false,
    },
  });
};
