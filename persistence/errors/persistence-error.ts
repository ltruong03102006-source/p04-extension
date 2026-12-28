import {
  createStructuredError,
  type ErrorCategory,
  type StructuredError,
} from '@/core/errors';
import { IdentityPolicyError } from '@/core/identity';

export class PersistenceError extends Error {
  readonly details: StructuredError;

  constructor(details: StructuredError, options?: { cause?: unknown }) {
    super(details.message, options);
    this.name = 'PersistenceError';
    this.details = details;
  }
}

export const createPersistenceError = (
  code: string,
  category: ErrorCategory,
  message: string,
  options?: {
    sourceId?: string | null;
    retryable?: boolean;
    cause?: unknown;
  },
): PersistenceError =>
  new PersistenceError(
    createStructuredError({
      code,
      category,
      message,
      sourceId: options?.sourceId ?? null,
      retryable: options?.retryable ?? false,
    }),
    options?.cause !== undefined ? { cause: options.cause } : undefined,
  );

export const mapToPersistenceError = (
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
  sourceId: string | null = null,
): PersistenceError => {
  if (error instanceof PersistenceError) {
    return error;
  }
  if (error instanceof IdentityPolicyError) {
    return new PersistenceError(
      {
        ...error.details,
        sourceId: error.details.sourceId ?? sourceId,
      },
      { cause: error },
    );
  }
  if (error instanceof Error && error.name === 'QuotaExceededError') {
    return createPersistenceError(
      'STORAGE_QUOTA_EXCEEDED',
      'STORAGE_ERROR',
      'Browser storage quota exceeded.',
      { sourceId, retryable: false, cause: error },
    );
  }
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : fallbackMessage;
  return createPersistenceError(fallbackCode, 'STORAGE_ERROR', message, {
    sourceId,
    retryable: false,
    cause: error,
  });
};
