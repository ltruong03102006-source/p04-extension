import { z } from 'zod';
import {
  contentTypeSchema,
  sourceIdSchema,
  type Author,
  type ContentType,
} from '../contracts';
import type { JsonObject } from '../validation/json';

export const IDENTITY_FORMAT_VERSION = 'v1';
export const CONTENT_HASH_VERSION = 'v1';

export const identityKindSchema = z.enum([
  'external-id',
  'canonical-url',
  'source-stable-key',
]);

export type IdentityKind = z.infer<typeof identityKindSchema>;

export interface HashService {
  sha256(value: string): Promise<string>;
}

export const identityCandidateSchema = z
  .object({
    sourceId: sourceIdSchema,
    contentType: contentTypeSchema,
    identityScope: z.string().min(1).nullable(),
    identityKind: identityKindSchema,
    identityValue: z.string().min(1),
  })
  .strict();

export type IdentityCandidate = z.infer<typeof identityCandidateSchema>;

export interface ResolvedIdentityAlias extends IdentityCandidate {
  readonly identityKey: string;
}

export interface ResolvedRecordIdentity {
  readonly primaryRecordId: string;
  readonly primaryIdentity: ResolvedIdentityAlias;
  readonly aliases: readonly ResolvedIdentityAlias[];
}

export interface UrlNormalizationPolicy {
  readonly stripTrackingParams?: boolean;
  readonly trackingParams?: readonly string[];
  readonly preserveFragment?: boolean;
  readonly baseUrl?: string;
}

export interface RecordIdentityCandidateInput {
  readonly sourceId: string;
  readonly contentType: ContentType;
  readonly identityScope: string | null;
  readonly externalId: string | null;
  readonly canonicalUrl: string | null;
  readonly sourceStableKey?: string | null;
  readonly urlPolicy?: UrlNormalizationPolicy;
}

export interface ContentHashInput {
  readonly type: ContentType;
  readonly title: string | null;
  readonly content: string | null;
  readonly author: Author | null;
  readonly publishedAt: string | null;
  readonly parentId: string | null;
  readonly stableContentMetadata?: JsonObject;
}
