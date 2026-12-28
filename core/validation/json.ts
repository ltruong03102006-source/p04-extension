import { z } from 'zod';

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

export interface JsonObject {
  [key: string]: JsonValue;
}

export type JsonArray = JsonValue[];

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z
      .custom<Record<string, unknown>>(isPlainObject, {
        message: 'Value must be a plain JSON-serializable object.',
      })
      .pipe(z.record(z.string(), jsonValueSchema)),
  ]),
);

export const jsonObjectSchema: z.ZodType<JsonObject> = z
  .custom<Record<string, unknown>>(isPlainObject, {
    message: 'Metadata must be a plain JSON-serializable object.',
  })
  .pipe(z.record(z.string(), jsonValueSchema));
