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

export const parseFacebookTimestamp = (
  raw: string | null | undefined,
  referenceNowMs: number = Date.now(),
): string | null => {
  if (!raw) {
    return null;
  }
  const text = raw.trim().toLowerCase();
  if (text.length === 0) {
    return null;
  }

  if (text === 'vừa xong' || text === 'just now') {
    return new Date(referenceNowMs).toISOString();
  }

  const vnFullDate =
    /(\d{1,2})\s*tháng\s*(\d{1,2})(?:[,\s]+(\d{4}))?(?:\s+lúc\s+(\d{1,2}):(\d{2}))?/i.exec(
      text,
    );
  if (vnFullDate?.[1] && vnFullDate[2]) {
    const day = Number.parseInt(vnFullDate[1], 10);
    const month = Number.parseInt(vnFullDate[2], 10);
    const refDate = new Date(referenceNowMs);
    const year = vnFullDate[3]
      ? Number.parseInt(vnFullDate[3], 10)
      : refDate.getFullYear();
    const hour = vnFullDate[4] ? Number.parseInt(vnFullDate[4], 10) : 0;
    const minute = vnFullDate[5] ? Number.parseInt(vnFullDate[5], 10) : 0;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
      if (Number.isFinite(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  const relMatch =
    /(\d+)\s*(phút|giờ|ngày|tuần|tháng|năm|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|week|weeks|month|months|year|years|m|h|d|w)(?=$|[\s,.;:!?])/i.exec(
      text,
    );
  if (relMatch?.[1] && relMatch[2]) {
    const amount = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount >= 0) {
      let unitMs = 0;
      if (unit === 'phút' || unit.startsWith('min') || unit === 'm') {
        unitMs = 60_000;
      } else if (unit === 'giờ' || unit.startsWith('h')) {
        unitMs = 3_600_000;
      } else if (unit === 'ngày' || unit.startsWith('d')) {
        unitMs = 86_400_000;
      } else if (unit === 'tuần' || unit.startsWith('w')) {
        unitMs = 7 * 86_400_000;
      } else if (unit === 'tháng' || unit.startsWith('month')) {
        unitMs = 30 * 86_400_000;
      } else if (unit === 'năm' || unit.startsWith('year')) {
        unitMs = 365 * 86_400_000;
      }
      if (unitMs > 0) {
        return new Date(referenceNowMs - amount * unitMs).toISOString();
      }
    }
  }

  const nativeMs = Date.parse(raw.trim());
  if (Number.isFinite(nativeMs)) {
    return new Date(nativeMs).toISOString();
  }
  return null;
};

export interface FacebookDomCandidateInput {
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
  readonly containerName: string | null;
  readonly contentText: string | null;
  readonly candidateLinks: readonly string[];
  readonly timestampText?: string | null;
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

  const refNowMs = Date.parse(input.collectedAt);
  const parsedPublishedAt = parseFacebookTimestamp(
    input.timestampText ?? null,
    Number.isFinite(refNowMs) ? refNowMs : Date.now(),
  );

  const record = normalizeFacebookPost(
    {
      externalPostId: identity.postId,
      containerId: input.containerId,
      containerType: input.containerType,
      containerName: input.containerName,
      content,
      publishedAt: parsedPublishedAt,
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
        timestampVerified: parsedPublishedAt !== null,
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

  const refNowMs = Date.parse(input.collectedAt);
  const parsedPublishedAt = parseFacebookTimestamp(
    input.ariaLabel ?? input.contentText,
    Number.isFinite(refNowMs) ? refNowMs : Date.now(),
  );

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
    publishedAt: parsedPublishedAt,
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
      timestampVerified: parsedPublishedAt !== null,
      isMock: false,
    },
  });
};
