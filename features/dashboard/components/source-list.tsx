import type { SourceDescriptor } from '@/collectors/contracts';
import { StatusBadge } from './status-badge';

interface SourceListProps {
  readonly sources: readonly SourceDescriptor[];
}

export const SourceList = ({ sources }: SourceListProps) => {
  if (sources.length === 0) {
    return <p className="muted-text">No sources registered.</p>;
  }

  return (
    <ul className="source-list">
      {sources.map((source) => (
        <li key={source.id} className="source-item">
          <div className="source-item-header">
            <span className="source-name">{source.name}</span>
            <StatusBadge status={source.status} />
          </div>
          <div className="source-meta">
            <span>ID: {source.id}</span>
            <span>Strategies: {source.capabilities.strategies.join(', ')}</span>
          </div>
          {source.healthMessage && (
            <p className="source-message">{source.healthMessage}</p>
          )}
        </li>
      ))}
    </ul>
  );
};
