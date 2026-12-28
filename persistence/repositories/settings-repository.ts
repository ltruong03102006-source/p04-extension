import type { z } from 'zod';
import { createValidationError } from '@/core/errors';
import { jsonValueSchema, type JsonValue } from '@/core/validation';
import type { SettingsRepository } from '../contracts/repositories';
import type { FinancialCollectorDatabase } from '../database/database';
import { PersistenceError } from '../errors/persistence-error';

export class DexieSettingsRepository implements SettingsRepository {
  constructor(
    private readonly db: FinancialCollectorDatabase,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async get<T extends JsonValue>(
    key: string,
    validator: z.ZodType<T>,
  ): Promise<T | null> {
    const entity = await this.db.settings.get(key);
    if (!entity) {
      return null;
    }
    const parsed = validator.safeParse(entity.value);
    if (!parsed.success) {
      throw new PersistenceError(
        createValidationError(
          `Stored setting "${key}" failed validation.`,
          parsed.error,
        ),
      );
    }
    return parsed.data;
  }

  async getOrDefault<T extends JsonValue>(
    key: string,
    validator: z.ZodType<T>,
    defaultValue: T,
  ): Promise<T> {
    const stored = await this.get(key, validator);
    return stored === null ? defaultValue : stored;
  }

  async set(key: string, value: JsonValue): Promise<void> {
    const parsed = jsonValueSchema.safeParse(value);
    if (!parsed.success) {
      throw new PersistenceError(
        createValidationError(
          `Setting "${key}" must be JSON-serializable.`,
          parsed.error,
        ),
      );
    }
    await this.db.settings.put({
      key,
      value: parsed.data,
      updatedAt: this.now(),
    });
  }
}
