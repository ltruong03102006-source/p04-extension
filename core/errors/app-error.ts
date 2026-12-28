import { z } from 'zod';
import { jsonObjectSchema, type JsonObject } from '../validation/json';

export const errorCategorySchema = z.enum([
  'NETWORK_ERROR',
  'RATE_LIMITED',
  'SOURCE_UNAVAILABLE',
  'PERMISSION_DENIED',
  'INVALID_PAYLOAD',
  'VALIDATION_ERROR',
  'IDENTITY_ERROR',
  'STORAGE_ERROR',
  'DELIVERY_ERROR',
  'CANCELLED',
  'INTERNAL_ERROR',
]);

export type ErrorCategory = z.infer<typeof errorCategorySchema>;

export const structuredErrorSchema = z
  .object({
    code: z.string().min(1),
    category: errorCategorySchema,
    message: z.string().min(1),
    sourceId: z.string().min(1).nullable(),
    retryable: z.boolean(),
    context: jsonObjectSchema,
  })
  .strict();

export type StructuredError = z.infer<typeof structuredErrorSchema>;

export interface CreateStructuredErrorInput {
  code: string;
  category: ErrorCategory;
  message: string;
  sourceId?: string | null;
  retryable: boolean;
  context?: JsonObject;
}

export const createStructuredError = (
  input: CreateStructuredErrorInput,
): StructuredError => ({
  code: input.code,
  category: input.category,
  message: input.message,
  sourceId: input.sourceId ?? null,
  retryable: input.retryable,
  context: input.context ?? {},
});

export const createValidationError = (
  message: string,
  error: z.ZodError,
  sourceId: string | null = null,
): StructuredError =>
  createStructuredError({
    code: 'VALIDATION_FAILED',
    category: 'VALIDATION_ERROR',
    message,
    sourceId,
    retryable: false,
    context: {
      issues: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      })),
    },
  });
