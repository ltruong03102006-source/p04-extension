import type { CollectionStatus, SourceStatus } from '@/core/contracts';

interface StatusBadgeProps {
  readonly status: CollectionStatus | SourceStatus;
}

export const StatusBadge = ({ status }: StatusBadgeProps) => (
  <span className={`status-badge status-${status}`}>{status}</span>
);
