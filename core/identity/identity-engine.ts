import { createStructuredError } from '../errors/app-error';
import { stableStringify } from '../validation/canonical-json';
import {
  IDENTITY_FORMAT_VERSION,
  identityCandidateSchema,
  type HashService,
  type IdentityCandidate,
  type RecordIdentityCandidateInput,
  type ResolvedIdentityAlias,
  type ResolvedRecordIdentity,
} from './contracts';
import { IdentityPolicyError, normalizeCanonicalUrl } from './url-normalizer';

export const serializeIdentityInput = (input: IdentityCandidate): string => {
  const validated = identityCandidateSchema.parse(input);
  return stableStringify({
    policyVersion: IDENTITY_FORMAT_VERSION,
    sourceId: validated.sourceId,
    contentType: validated.contentType,
    identityScope: validated.identityScope,
    identityKind: validated.identityKind,
    identityValue: validated.identityValue,
  });
};

export const generateIdentityKey = async (
  input: IdentityCandidate,
  hashService: HashService,
): Promise<string> => {
  const serialized = serializeIdentityInput(input);
  const digest = await hashService.sha256(serialized);
  return `idk_${IDENTITY_FORMAT_VERSION}_${digest}`;
};

export const generateRecordId = async (
  input: IdentityCandidate,
  hashService: HashService,
): Promise<string> => {
  const serialized = serializeIdentityInput(input);
  const digest = await hashService.sha256(serialized);
  return `fin_${IDENTITY_FORMAT_VERSION}_${digest}`;
};

export const buildIdentityCandidates = (
  input: RecordIdentityCandidateInput,
): readonly IdentityCandidate[] => {
  const candidates: IdentityCandidate[] = [];
  const trimmedExternalId = input.externalId?.trim() ?? '';
  if (trimmedExternalId.length > 0) {
    candidates.push(
      identityCandidateSchema.parse({
        sourceId: input.sourceId,
        contentType: input.contentType,
        identityScope: input.identityScope,
        identityKind: 'external-id',
        identityValue: trimmedExternalId,
      }),
    );
  }

  if (input.canonicalUrl !== null && input.canonicalUrl.trim().length > 0) {
    const normalizedUrl = normalizeCanonicalUrl(
      input.canonicalUrl,
      input.urlPolicy,
    );
    candidates.push(
      identityCandidateSchema.parse({
        sourceId: input.sourceId,
        contentType: input.contentType,
        identityScope: input.identityScope,
        identityKind: 'canonical-url',
        identityValue: normalizedUrl,
      }),
    );
  }

  const trimmedStableKey = input.sourceStableKey?.trim() ?? '';
  if (trimmedStableKey.length > 0) {
    candidates.push(
      identityCandidateSchema.parse({
        sourceId: input.sourceId,
        contentType: input.contentType,
        identityScope: input.identityScope,
        identityKind: 'source-stable-key',
        identityValue: trimmedStableKey,
      }),
    );
  }

  if (candidates.length === 0) {
    throw new IdentityPolicyError(
      createStructuredError({
        code: 'INVALID_IDENTITY',
        category: 'IDENTITY_ERROR',
        message:
          'At least one stable identity (externalId, canonicalUrl, or sourceStableKey) is required.',
        sourceId: input.sourceId,
        retryable: false,
      }),
    );
  }

  return candidates;
};

export const resolveRecordIdentity = async (
  input: RecordIdentityCandidateInput,
  hashService: HashService,
): Promise<ResolvedRecordIdentity> => {
  const candidates = buildIdentityCandidates(input);
  const aliases: ResolvedIdentityAlias[] = await Promise.all(
    candidates.map(async (candidate) => ({
      ...candidate,
      identityKey: await generateIdentityKey(candidate, hashService),
    })),
  );
  const primaryCandidate = candidates[0];
  const primaryIdentity = aliases[0];
  if (!primaryCandidate || !primaryIdentity) {
    throw new IdentityPolicyError(
      createStructuredError({
        code: 'INVALID_IDENTITY',
        category: 'IDENTITY_ERROR',
        message: 'No valid identity candidate resolved.',
        sourceId: input.sourceId,
        retryable: false,
      }),
    );
  }
  const primaryRecordId = await generateRecordId(primaryCandidate, hashService);
  return {
    primaryRecordId,
    primaryIdentity,
    aliases,
  };
};
