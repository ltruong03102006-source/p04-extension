import type { FinancialRecord } from '@/core/contracts';
import {
  collectionEventSchema,
  type CollectionEvent,
} from '@/core/events';
import {
  deliveryBatchSchema,
  type DeliveryBatch,
} from '../contracts';

export type ExportFormat = 'json' | 'jsonl';
export type ExportMode = 'incremental' | 'snapshot' | 'replay';

export const formatEventsAsJson = (batch: DeliveryBatch): string => {
  const validated = deliveryBatchSchema.parse(batch);
  return JSON.stringify(validated, null, 2);
};

export const formatEventsAsJsonl = (
  events: readonly CollectionEvent[],
): string => {
  return events
    .map((event) => JSON.stringify(collectionEventSchema.parse(event)))
    .join('\n');
};

export const formatSnapshotAsJson = (
  records: readonly FinancialRecord[],
  meta: {
    readonly batchId: string;
    readonly createdAt: string;
  },
): string =>
  JSON.stringify(
    {
      schemaVersion: 1,
      exportType: 'snapshot',
      batchId: meta.batchId,
      createdAt: meta.createdAt,
      recordCount: records.length,
      records,
    },
    null,
    2,
  );

export const formatSnapshotAsJsonl = (
  records: readonly FinancialRecord[],
): string => records.map((record) => JSON.stringify(record)).join('\n');

export const buildExportFilename = (
  mode: ExportMode,
  format: ExportFormat,
  createdAtIso: string,
  batchId: string,
): string => {
  const safeStamp = createdAtIso.replace(/[:.]/g, '-');
  return `financial-data-collector/${mode}-${safeStamp}-${batchId}.${format}`;
};
