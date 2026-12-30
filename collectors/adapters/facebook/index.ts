export {
  FACEBOOK_COMMENT_QUERY_KEYS,
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  FACEBOOK_VIRTUALIZED_ATTR,
  dedupeElementsByIdentity,
  isCommentPermalink,
  matchesFacebookPermalinkScope,
  parseFacebookDomCandidate,
  parseFacebookDomComment,
  parseFacebookTimestamp,
  resolveFacebookPostIdentityFromLinks,
  resolveFacebookScope,
  type FacebookDomCandidateInput,
  type FacebookDomCommentInput,
  type FacebookDomParseResult,
  type FacebookIdentityResolution,
  type FacebookScopeResolution,
} from './facebook-dom-parser';
export {
  FACEBOOK_ORIGIN,
  FACEBOOK_SOURCE_ID,
  extractFacebookPostIdFromUrl,
  isFacebookUrl,
  normalizeFacebookPost,
  type FacebookNormalizationOptions,
  type FacebookRawPostInput,
  type FacebookSelectorConfig,
} from './facebook-post-parser';
export {
  FACEBOOK_SOCIAL_CAPABILITIES,
  FacebookDomPostCollector,
  type FacebookDomPostCollectorOptions,
} from './facebook-source-foundation';
