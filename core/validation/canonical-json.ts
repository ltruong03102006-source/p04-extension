import { jsonValueSchema, type JsonValue } from './json';

const normalizeForSerialization = (
  value: unknown,
  seen: WeakSet<object>,
): JsonValue => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot serialize non-finite number to canonical JSON.');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new Error(`Unsupported value type "${typeof value}" in canonical JSON.`);
  }
  if (seen.has(value)) {
    throw new Error('Cannot serialize circular structure to canonical JSON.');
  }
  seen.add(value);
  if (Array.isArray(value)) {
    const normalizedArray = value.map((item) =>
      normalizeForSerialization(item, seen),
    );
    seen.delete(value);
    return normalizedArray;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Cannot serialize non-plain object to canonical JSON.');
  }
  const entries = Object.entries(value).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const result: { [key: string]: JsonValue } = {};
  for (const [key, entryValue] of entries) {
    result[key] = normalizeForSerialization(entryValue, seen);
  }
  seen.delete(value);
  return result;
};

export const stableStringify = (value: JsonValue): string => {
  const parsed = jsonValueSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('Value is not valid JSON-safe data.');
  }
  const normalized = normalizeForSerialization(parsed.data, new WeakSet());
  return JSON.stringify(normalized);
};
