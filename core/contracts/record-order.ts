import type { FinancialRecord } from './record';

type RecordChronology = Pick<FinancialRecord,'id' | 'publishedAt' | 'firstCollectedAt'>;

const timeValue = (timestamp: string | null): number => {
  const value = timestamp === null ? Number.NaN : Date.parse(timestamp);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
};

export const compareRecordsByPublication = (left: RecordChronology, right: RecordChronology): number => {
  const leftPublished = timeValue(left.publishedAt);
  const rightPublished = timeValue(right.publishedAt);
  if (leftPublished !== rightPublished) return leftPublished > rightPublished ? -1 : 1;

  const leftCollected = timeValue(left.firstCollectedAt);
  const rightCollected = timeValue(right.firstCollectedAt);
  if (leftCollected !== rightCollected) return leftCollected > rightCollected ? -1 : 1;

  return left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
};