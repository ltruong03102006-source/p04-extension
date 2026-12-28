import { stableStringify } from '../validation/canonical-json';
import type { JsonObject } from '../validation/json';
import {
  CONTENT_HASH_VERSION,
  type ContentHashInput,
  type HashService,
} from './contracts';

export const buildHashableProjection = (input: ContentHashInput): JsonObject => ({
  hashVersion: CONTENT_HASH_VERSION,
  type: input.type,
  title: input.title,
  content: input.content,
  author: input.author
    ? {
        externalId: input.author.externalId,
        displayName: input.author.displayName,
        profileUrl: input.author.profileUrl,
      }
    : null,
  publishedAt: input.publishedAt,
  parentId: input.parentId,
  stableContentMetadata: input.stableContentMetadata ?? {},
});

export const computeContentHash = async (
  input: ContentHashInput,
  hashService: HashService,
): Promise<string> => {
  const projection = buildHashableProjection(input);
  const serialized = stableStringify(projection);
  const digest = await hashService.sha256(serialized);
  return `ch_${CONTENT_HASH_VERSION}_${digest}`;
};
