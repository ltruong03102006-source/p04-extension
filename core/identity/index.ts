export {
  CONTENT_HASH_VERSION,
  IDENTITY_FORMAT_VERSION,
  identityCandidateSchema,
  identityKindSchema,
  type ContentHashInput,
  type HashService,
  type IdentityCandidate,
  type IdentityKind,
  type RecordIdentityCandidateInput,
  type ResolvedIdentityAlias,
  type ResolvedRecordIdentity,
  type UrlNormalizationPolicy,
} from './contracts';
export {
  buildHashableProjection,
  computeContentHash,
} from './content-hash-engine';
export {
  buildIdentityCandidates,
  generateIdentityKey,
  generateRecordId,
  resolveRecordIdentity,
  serializeIdentityInput,
} from './identity-engine';
export {
  DEFAULT_TRACKING_PARAMS,
  IdentityPolicyError,
  normalizeCanonicalUrl,
} from './url-normalizer';
