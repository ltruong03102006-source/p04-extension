import { z } from 'zod';

export const contentTypeSchema = z.enum([
  'news',
  'post',
  'comment',
  'message',
  'announcement',
  'video',
  'market_data',
]);

export type ContentType = z.infer<typeof contentTypeSchema>;

export const collectionModeSchema = z.enum([
  'initial',
  'incremental',
  'catch-up',
]);

export type CollectionMode = z.infer<typeof collectionModeSchema>;

export const collectionStrategySchema = z.enum([
  'api',
  'rss',
  'http',
  'dom',
  'stream',
  'mock',
]);

export type CollectionStrategy = z.infer<typeof collectionStrategySchema>;

export const collectionStatusSchema = z.enum([
  'idle',
  'initializing',
  'running',
  'paused',
  'recovering',
  'error',
]);

export type CollectionStatus = z.infer<typeof collectionStatusSchema>;

export const sourceStatusSchema = z.enum([
  'idle',
  'collecting',
  'waiting',
  'rate_limited',
  'unavailable',
  'permission_required',
  'disabled',
  'error',
]);

export type SourceStatus = z.infer<typeof sourceStatusSchema>;

export const sourceIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, {
    message: 'Source ID must be a lowercase alphanumeric slug.',
  });

export type SourceId = z.infer<typeof sourceIdSchema>;

export const KNOWN_SOURCE_IDS = [
  'cafef',
  'fireant',
  '24hmoney',
  'vietstock',
  'facebook',
  'telegram',
  'x',
  'youtube',
  'mock',
] as const;
