import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import { SourceList } from '@/features/dashboard/components/source-list';
import { StatusBadge } from '@/features/dashboard/components/status-badge';
import {
  refreshExtensionState,
  useExtensionSnapshot,
} from '@/features/dashboard/status-store';
import { runMockCollection } from '@/infrastructure/browser/runtime-client';
import type { MockCollectionData } from '@/infrastructure/messaging';
import {
  APP_COLLECTION_MODE,
  APP_ENVIRONMENT,
  APP_NAME,
  APP_VERSION,
} from '@/shared/constants/app';

export const App = () => {
  const snapshot = useExtensionSnapshot();
  const [isCollecting, setIsCollecting] = useState(false);
  const [mockResult, setMockResult] = useState<MockCollectionData | null>(null);
  const [collectionError, setCollectionError] =
    useState<StructuredError | null>(null);

  const handleRunMockCollection = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);

    const response = await runMockCollection();
    setIsCollecting(false);

    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }

    setMockResult(response.data);
  };

  return (
    <main className="panel-shell">
      <header className="panel-header">
        <div>
          <h1 className="panel-title">
            {snapshot.systemStatus?.name ?? APP_NAME}
          </h1>
          <p className="panel-subtitle">
            Phase 1 Foundation &middot; v
            {snapshot.systemStatus?.version ?? APP_VERSION}
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            void refreshExtensionState();
          }}
          disabled={snapshot.phase === 'loading'}
        >
          Refresh
        </button>
      </header>

      <section className="section" aria-labelledby="system-heading">
        <h2 id="system-heading" className="section-title">
          System Overview
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>System Status</dt>
            <dd>
              {snapshot.systemStatus ? (
                <StatusBadge status={snapshot.systemStatus.status} />
              ) : (
                <span className="muted-text">
                  {snapshot.phase === 'error' ? 'error' : 'loading...'}
                </span>
              )}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Environment</dt>
            <dd className="mono-text">
              {snapshot.systemStatus?.environment ?? APP_ENVIRONMENT}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Collection Mode</dt>
            <dd className="mono-text">
              {snapshot.systemStatus?.collectionMode ?? APP_COLLECTION_MODE}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Registered Sources</dt>
            <dd>{snapshot.systemStatus?.registeredSourceCount ?? 0}</dd>
          </div>
        </dl>

        {snapshot.error && (
          <div className="error-box" role="alert">
            <strong>
              {snapshot.error.code} ({snapshot.error.category})
            </strong>
            <p>{snapshot.error.message}</p>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="sources-heading">
        <h2 id="sources-heading" className="section-title">
          Registered Sources
        </h2>
        <SourceList sources={snapshot.sources} />
      </section>

      <section className="section" aria-labelledby="mock-heading">
        <div className="section-header">
          <h2 id="mock-heading" className="section-title">
            Mock Collection
          </h2>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              void handleRunMockCollection();
            }}
            disabled={isCollecting}
          >
            {isCollecting ? 'Running...' : 'Run Mock Collection'}
          </button>
        </div>

        <p className="mock-notice">
          Deterministic fixture data only (<code>example.com</code>). No real
          websites are crawled and no data leaves this extension.
        </p>

        {collectionError && (
          <div className="error-box" role="alert">
            <strong>
              {collectionError.code} ({collectionError.category})
            </strong>
            <p>{collectionError.message}</p>
          </div>
        )}

        {mockResult && (
          <div className="result-block">
            <div className="result-summary">
              <span>
                Source: <strong>{mockResult.sourceId}</strong>
              </span>
              <span>
                Mock records returned: <strong>{mockResult.count}</strong>
              </span>
            </div>
            <pre className="json-preview" aria-label="Mock records JSON preview">
              {JSON.stringify(mockResult.records, null, 2)}
            </pre>
          </div>
        )}
      </section>
    </main>
  );
};
