import { z } from 'zod';
import {
  isoUtcTimestampSchema,
  jsonObjectSchema,
  safeHttpUrlSchema,
} from '../validation';
import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
} from './record';

import { getTelegramRecordLinks, hasTelegramDomEvidence } from './telegram-provenance';
import { getFacebookRecordLink } from './facebook-provenance';
import { hasZaloDomEvidence } from './zalo-provenance';

export const SOCIAL_RECORD_SCHEMA_VERSION = 1;
export const SOCIAL_INGESTION_VERIFICATION_VERSION = 1;

export const socialSourceIdSchema = z.enum(['facebook', 'zalo', 'telegram']);
export type SocialSourceId = z.infer<typeof socialSourceIdSchema>;

export const socialRecordTypeSchema = z.enum(['post', 'comment', 'message']);
export type SocialRecordType = z.infer<typeof socialRecordTypeSchema>;

export const socialCollectionMethodSchema = z.enum(['official-api', 'dom', 'public-preview']);
export type SocialCollectionMethod = z.infer<
  typeof socialCollectionMethodSchema
>;

export const socialCollectionModeSchema = z.enum([
  'polling',
  'event-driven',
  'hybrid',
]);
export type SocialCollectionMode = z.infer<typeof socialCollectionModeSchema>;

export const socialContainerTypeSchema = z.enum([
  'page',
  'group',
  'channel',
  'thread',
]);
export type SocialContainerType = z.infer<typeof socialContainerTypeSchema>;

export const socialPermissionStatusSchema = z.enum([
  'not_configured',
  'authorization_required',
  'authorized',
  'access_restricted',
]);
export type SocialPermissionStatus = z.infer<
  typeof socialPermissionStatusSchema
>;

export const socialRuntimeStatusSchema = z.enum([
  'disabled',
  'not_configured',
  'authorization_required',
  'waiting_for_tab',
  'ready',
  'collecting',
  'rate_limited',
  'access_restricted',
  'error',
]);
export type SocialRuntimeStatus = z.infer<typeof socialRuntimeStatusSchema>;

export const identityConfidenceSchema = z.enum(['high', 'low']);
export type IdentityConfidence = z.infer<typeof identityConfidenceSchema>;

export const socialRecordSchema = z
  .object({
    id: z.string().min(1),
    schemaVersion: z.literal(SOCIAL_RECORD_SCHEMA_VERSION),
    source: socialSourceIdSchema,
    type: socialRecordTypeSchema,
    externalId: z.string().min(1).nullable(),
    containerId: z.string().min(1),
    containerName: z.string().min(1).nullable(),
    content: z.string().nullable(),
    parentId: z.string().min(1).nullable(),
    rootId: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    updatedAt: isoUtcTimestampSchema.nullable(),
    collectedAt: isoUtcTimestampSchema,
    sourceUrl: safeHttpUrlSchema.nullable(),
    collectionMethod: socialCollectionMethodSchema,
    identityConfidence: identityConfidenceSchema,
    metadata: jsonObjectSchema,
  })
  .strict();

export type SocialRecord = z.infer<typeof socialRecordSchema>;

export const authorizedSocialTargetSchema = z
  .object({
    source: socialSourceIdSchema,
    containerId: z.string().min(1),
    containerType: socialContainerTypeSchema,
    displayName: z.string().min(1),
    enabled: z.boolean().default(false),
    scopeVerified: z.boolean().default(false),
    preferredMethod: socialCollectionMethodSchema,
    permissionStatus: socialPermissionStatusSchema,
    collectionStatus: socialRuntimeStatusSchema,
    parentContainerId: z.string().min(1).optional(),
    parentExternalId: z.string().min(1).optional(),
  })
  .strict()
  .transform(({parentContainerId,parentExternalId,...target}) => ({
    ...target,
    ...(parentContainerId !== undefined ? {parentContainerId} : {}),
    ...(parentExternalId !== undefined ? {parentExternalId} : {}),
  }));

export type AuthorizedSocialTarget = z.infer<
  typeof authorizedSocialTargetSchema
>;

export interface SocialIdentityInput {
  readonly source: SocialSourceId;
  readonly type: SocialRecordType;
  readonly containerId: string;
  readonly externalId: string | null;
  readonly sourceUrl?: string | null;
}

export const resolveSocialIdentityConfidence = (
  input: SocialIdentityInput,
): IdentityConfidence => {
  if (input.externalId !== null && input.externalId.trim().length > 0) {
    return 'high';
  }
  return 'low';
};

export const buildSocialStableKey = (input: SocialIdentityInput): string => {
  const scope = input.containerId.trim();
  const ext = input.externalId?.trim() ?? '';
  if (ext.length > 0) {
    return `${input.source}:${input.type}:${scope}:${ext}`;
  }
  const url = input.sourceUrl?.trim() ?? '';
  if (url.length > 0) {
    return `${input.source}:${input.type}:${scope}:url:${url}`;
  }
  return `${input.source}:${input.type}:${scope}:unresolved`;
};

export const isVerifiedDeliveryRecord = (record: Pick<FinancialRecord, 'sourceId' | 'externalId' | 'metadata'>): boolean => {
  if (!socialSourceIdSchema.safeParse(record.sourceId).success) return true;
  if (record.sourceId === 'telegram' && record.metadata['collectionMethod'] === 'dom' && !hasTelegramDomEvidence(record)) return false;
  if (record.sourceId === 'facebook' && record.metadata['collectionMethod'] === 'dom' && !getFacebookRecordLink(record)) return false;
  if (record.sourceId === 'zalo' && record.metadata['collectionMethod'] === 'dom' && !hasZaloDomEvidence(record)) return false;
  return record.metadata['socialVerificationVersion'] === SOCIAL_INGESTION_VERIFICATION_VERSION &&
    record.metadata['identityConfidence'] === 'high' && record.metadata['socialQualityDecision'] === 'accepted' &&
    typeof record.metadata['socialQualityPolicyVersion'] === 'number' && record.metadata['socialQualityPolicyVersion'] >= 2;
};

export const toFinancialRecordFromSocial = (
  record: SocialRecord,
): FinancialRecord => {
  const isSpaFragmentUrl =
    record.sourceUrl !== null && record.sourceUrl.includes('#');
  const useNullCanonical = isSpaFragmentUrl || record.type === 'comment';
  const telegramPermalink = record.source === 'telegram' ? getTelegramRecordLinks({
    externalId: record.externalId,
    metadata: { ...record.metadata, containerId: record.containerId, sourceUrl: record.sourceUrl, collectionMethod: record.collectionMethod },
  }).message : null;
  const facebookPermalink = record.source === 'facebook' ? getFacebookRecordLink({
    externalId: record.externalId,
    metadata: { ...record.metadata, containerId: record.containerId, rootId: record.rootId, sourceUrl: record.sourceUrl },
  })?.itemUrl : null;
  return financialRecordSchema.parse({
    schemaVersion: RECORD_SCHEMA_VERSION,
    id: record.id,
    sourceId: record.source,
    externalId: record.externalId ?? buildSocialStableKey(record),
    type: record.type,
    title: record.containerName,
    content: record.content,
    canonicalUrl: telegramPermalink ?? facebookPermalink ?? (useNullCanonical ? null : record.sourceUrl),
    author: null,
    parentId: record.parentId,
    publishedAt: record.publishedAt,
    sourceUpdatedAt: record.updatedAt,
    firstCollectedAt: record.collectedAt,
    lastCollectedAt: record.collectedAt,
    contentHash: `pending-${buildSocialStableKey(record)}`,
    version: 1,
    metadata: {
      ...record.metadata,
      sourceUrl: record.sourceUrl,
      containerId: record.containerId,
      containerName: record.containerName,
      rootId: record.rootId,
      collectionMethod: record.collectionMethod,
      identityConfidence: record.identityConfidence,
      socialSchemaVersion: record.schemaVersion,
    },
  });
};
