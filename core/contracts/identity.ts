import { z } from 'zod';
import { contentTypeSchema, sourceIdSchema } from './content';

export const IDENTITY_POLICY_VERSION = 1;

export const identityKeySourceSchema = z.enum([
  'external_id',
  'canonical_url',
  'adapter_key',
]);

export type IdentityKeySource = z.infer<typeof identityKeySourceSchema>;

export const identityInputSchema = z
  .object({
    sourceId: sourceIdSchema,
    contentType: contentTypeSchema,
    identityScope: z.string().min(1),
    keySource: identityKeySourceSchema,
    stableIdentityKey: z.string().min(1),
  })
  .strict();

export type IdentityInput = z.infer<typeof identityInputSchema>;

export const identityResolutionResultSchema = z
  .object({
    policyVersion: z.number().int().positive(),
    recordId: z.string().min(1),
    keySource: identityKeySourceSchema,
    identityScope: z.string().min(1),
    stableIdentityKey: z.string().min(1),
  })
  .strict();

export type IdentityResolutionResult = z.infer<
  typeof identityResolutionResultSchema
>;

export interface IdentityResolver {
  resolve(input: IdentityInput): Promise<IdentityResolutionResult>;
}
