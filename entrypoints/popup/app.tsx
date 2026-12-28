import { useState } from 'react';
import { StatusBadge } from '@/features/dashboard/components/status-badge';
import {
  refreshExtensionState,
  useExtensionSnapshot,
} from '@/features/dashboard/status-store';
import { openSidePanel } from '@/infrastructure/browser/runtime-client';
import {
  APP_COLLECTION_MODE,
  APP_NAME,
  APP_VERSION,
} from '@/shared/constants/app';

export const App = () => {
  const snapshot = useExtensionSnapshot();
  const [panelError, setPanelError] = useState<string | null>(null);

  const handleOpenSidePanel = async (): Promise<void> => {
    setPanelError(null);
    try {
      await openSidePanel();
    } catch (error) {
      setPanelError(
        error instanceof Error ? error.message : 'Unable to open side panel.',
      );
    }
  };

  return (
    <main className="popup-shell">
      <header className="popup-header">
        <h1 className="popup-title">
          {snapshot.systemStatus?.name ?? APP_NAME}
        </h1>
        <span className="version-tag">
          v{snapshot.systemStatus?.version ?? APP_VERSION}
        </span>
      </header>

      <dl className="info-grid">
        <div className="info-row">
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
        <div className="info-row">
          <dt>Collection Mode</dt>
          <dd className="mono-text">
            {snapshot.systemStatus?.collectionMode ?? APP_COLLECTION_MODE}
          </dd>
        </div>
      </dl>

      {snapshot.error && (
        <div className="error-box" role="alert">
          <strong>{snapshot.error.code}</strong>
          <p>{snapshot.error.message}</p>
        </div>
      )}

      {panelError && (
        <div className="error-box" role="alert">
          <p>{panelError}</p>
        </div>
      )}

      <div className="popup-actions">
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            void handleOpenSidePanel();
          }}
        >
          Open Side Panel
        </button>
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
      </div>
    </main>
  );
};
