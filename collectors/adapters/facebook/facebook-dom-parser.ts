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

export type FacebookScopeResolution =
  | { readonly status: 'verified'; readonly containerId: string; readonly containerType: 'group' | 'page' }
  | { readonly status: 'unsupported' | 'unverified'; readonly reason: 'unsupported_context' | 'scope_unverified' };

const RESERVED_GROUP_PATHS = new Set([
  'feed', 'discover', 'discovery', 'create', 'search', 'joins', 'your_groups',
  'suggested', 'manage', 'notifications', 'groups', 'membership',
]);

const isGroupScopeId = (id: string): boolean =>
  /^[A-Za-z0-9._-]+$/.test(id) && !RESERVED_GROUP_PATHS.has(id.toLowerCase());

const parseFacebookScopeUrl = (rawUrl: string): URL | null => {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' &&
      ['www.facebook.com', 'facebook.com', 'm.facebook.com'].includes(url.hostname) &&
      url.port === '' && url.username === '' && url.password === ''
      ? url : null;
  } catch {
    return null;
  }
};

const RESERVED_PAGE_PATHS = new Set([...RESERVED_GROUP_PATHS, 'me','home','profile.php','story.php','permalink.php','login','logout','watch','reels','marketplace','messages','settings','share','photo','photos','events','pages','help','friends','notifications','search','gaming']);

export const resolveFacebookScope = (rawUrl: string, approvedPageIds:ReadonlySet<string>=new Set()): FacebookScopeResolution => {
  const url = parseFacebookScopeUrl(rawUrl);
  if (!url) return { status: 'unsupported', reason: 'unsupported_context' };
  const group = /^\/groups\/([A-Za-z0-9._-]+)(?:\/(?:feed|(?:posts|permalink)\/[A-Za-z0-9]+))?\/?$/i.exec(url.pathname);
  if (group?.[1] && isGroupScopeId(group[1])) {
    return { status: 'verified', containerId: group[1], containerType: 'group' };
  }
  const page = /^\/pages\/[^/]+\/([0-9]+)(?:\/(?:posts|permalink)\/[A-Za-z0-9]+)?\/?$/i.exec(url.pathname);
  if (page?.[1]) {
    return { status: 'verified', containerId: page[1], containerType: 'page' };
  }
  const namedPage = /^\/([A-Za-z0-9._-]+)(?:\/(?:posts|permalink)\/(?:\d+|pfbid[A-Za-z0-9]+))?\/?$/i.exec(url.pathname);
  const username = namedPage?.[1];
  if(username && !RESERVED_PAGE_PATHS.has(username.toLowerCase()) && approvedPageIds.has(username)) return {status:'verified',containerId:username,containerType:'page'};
  return { status: 'unverified', reason: 'scope_unverified' };
};

export const matchesFacebookPermalinkScope = (
  rawUrl: string,
  containerId: string,
  containerType?: 'group' | 'page',
): boolean => {
  const url = parseFacebookScopeUrl(rawUrl);
  if (!url) return false;
  const group = /^\/groups\/([A-Za-z0-9._-]+)\/(?:posts|permalink)\/(?:\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname);
  if (group?.[1]) {
    return containerType !== 'page' && isGroupScopeId(group[1]) && group[1] === containerId;
  }
  const page = /^\/pages\/[^/]+\/(\d+)\/(?:posts|permalink)\/(?:\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname)
    ?? /^\/([A-Za-z0-9._-]+)\/(?:posts|permalink)\/(?:\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname);
  return containerType !== 'group' && page?.[1] === containerId;
};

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

  if (text === 'vừa xong' || text === 'just now') return null;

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
    if (!vnFullDate[3] || !vnFullDate[4] || !vnFullDate[5]) return null;
    const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (
      Number.isFinite(candidate.getTime()) &&
      candidate.getFullYear() === year &&
      candidate.getMonth() === month - 1 &&
      candidate.getDate() === day &&
      candidate.getHours() === hour &&
      candidate.getMinutes() === minute
    ) {
      return candidate.toISOString();
    }
    return null;
  }

  const relMatch =
    /(\d+)\s*(phút|giờ|ngày|tuần|tháng|năm|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|week|weeks|month|months|year|years|m|h|d|w)(?=$|[\s,.;:!?])/i.exec(
      text,
    );
  if (relMatch) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/i.exec(raw.trim());
  if (iso?.[1] && iso[2] && iso[3]) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    const nativeMs = Date.parse(raw.trim());
    if (
      Number.isFinite(nativeMs) &&
      calendar.getUTCFullYear() === year &&
      calendar.getUTCMonth() === month - 1 &&
      calendar.getUTCDate() === day
    ) return new Date(nativeMs).toISOString();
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
        | 'unresolved_identity'
        | 'scope_mismatch';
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
  if (content.length === 0 && !input.hasMedia) {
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

  if (!matchesFacebookPermalinkScope(identity.permalink, input.containerId, input.containerType)) {
    return { status: 'skipped', reason: 'scope_mismatch' };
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
  readonly containerType?: 'page' | 'group';
  readonly containerName: string | null;
  readonly commentPermalink: string;
  readonly contentText: string | null;
  readonly ariaLabel: string | null;
  readonly timestampText?: string | null;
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
  if (!matchesFacebookPermalinkScope(input.commentPermalink, containerId, input.containerType)) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.commentPermalink);
  } catch {
    return null;
  }

  if(parsedUrl.searchParams.getAll('comment_id').length!==1||parsedUrl.searchParams.getAll('reply_comment_id').length>1)return null;
  const rootCommentId = parsedUrl.searchParams.get('comment_id')?.trim() || null;
  const replyCommentId =
    parsedUrl.searchParams.get('reply_comment_id')?.trim() || null;
  const externalId = replyCommentId ?? rootCommentId;
  if (!externalId || !/^\d+$/.test(externalId) || (replyCommentId !== null && (!rootCommentId || !/^\d+$/.test(rootCommentId)))) {
    return null;
  }

  const cleanPostUrl = parsedUrl.origin + parsedUrl.pathname;
  const parentPostId = extractFacebookPostIdFromUrl(cleanPostUrl);
  if (!parentPostId) return null;
  if(replyCommentId!==null&&replyCommentId===rootCommentId)return null;
  const isReply = replyCommentId !== null && rootCommentId !== null;
  const commentUrl = new URL(cleanPostUrl);
  if (rootCommentId) commentUrl.searchParams.set('comment_id', rootCommentId);
  if (replyCommentId) commentUrl.searchParams.set('reply_comment_id', replyCommentId);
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
    input.timestampText ?? input.ariaLabel,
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
    sourceUrl: commentUrl.href,
    collectionMethod: 'dom',
    identityConfidence: 'high',
    metadata: {
      containerType: input.containerType ?? null,
      isReply,
      commentKind: isReply ? 'reply' : 'article_comment',
      parentCommentExternalId: isReply ? rootCommentId : null,
      parentPostId,
      rootCommentId,
      replyCommentId,
      ariaLabel: input.ariaLabel?.trim() || null,
      timestampVerified: parsedPublishedAt !== null,
      isMock: false,
    },
  });
};
