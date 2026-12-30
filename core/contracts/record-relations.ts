import { z } from 'zod';
import type { FinancialRecord } from './record';

export const relatedRecordRootSchema = z.object({
  type: z.enum(['news', 'post']),
  externalId: z.string().min(1),
  containerId: z.string().min(1).nullable(),
}).strict();

export type RelatedRecordRoot = z.infer<typeof relatedRecordRootSchema>;

export const getRelatedRecordRoot = (record: FinancialRecord): RelatedRecordRoot | null => {
  if (!record.externalId || (record.type !== 'news' && record.type !== 'post')) return null;
  const containerId = record.metadata['containerId'];
  if (record.type === 'post' && typeof containerId !== 'string') return null;
  return { type: record.type, externalId: record.externalId, containerId: typeof containerId === 'string' ? containerId : null };
};

export const matchesRelatedRecordRoot = (record: FinancialRecord, root: RelatedRecordRoot): boolean => {
  if (record.type !== 'comment') return false;
  if (root.type === 'news') return record.metadata['articleExternalId'] === root.externalId;
  return root.containerId !== null &&
    (record.metadata['relatedContainerId'] ?? record.metadata['containerId']) === root.containerId &&
    record.metadata['rootId'] === root.externalId;
};
