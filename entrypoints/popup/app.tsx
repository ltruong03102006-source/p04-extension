import { useState } from 'react';
import {
  ErrorBanner,
  KpiCard,
  StatusPill,
} from '@/features/dashboard/components/ui-primitives';
import {
  computeRealRecordCount,
  isRealSource,
} from '@/features/dashboard/models/ui-models';
import {
  refreshExtensionState,
  useExtensionSnapshot,
} from '@/features/dashboard/status-store';
import {
  openSidePanel,
  pauseCollection,
  resumeCollection,
  runCollectionNow,
  startCollection,
} from '@/infrastructure/browser/runtime-client';

export const App = () => {
  const snapshot = useExtensionSnapshot();
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const realSources = (snapshot.engineStatus?.sources ?? []).filter((src) =>
    isRealSource(src.sourceId),
  );
  const enabledCount = realSources.filter((src) => src.enabled).length;
  const totalRealRecords = computeRealRecordCount(
    snapshot.storageStats?.recordsBySource,
  );
  const desiredState = snapshot.engineStatus?.desiredState ?? 'stopped';
  const runtimeStatus = snapshot.engineStatus?.runtimeStatus ?? 'idle';

  const handleEngineAction = async (
    action: () => ReturnType<typeof startCollection>,
  ): Promise<void> => {
    setIsBusy(true);
    setErrorMessage(null);
    const response = await action();
    setIsBusy(false);
    if (!response.ok) {
      setErrorMessage(response.error.message);
      return;
    }
    await refreshExtensionState();
  };

  const handleOpenDashboard = async (): Promise<void> => {
    setErrorMessage(null);
    try {
      await openSidePanel();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Không thể mở bảng điều khiển.',
      );
    }
  };

  return (
    <main className="popup-shell">
      <div className="card-header">
        <div>
          <h1 className="header-title">Financial Data Collector</h1>
          <p className="header-subtitle">Bảng điều khiển nhanh</p>
        </div>
        <StatusPill
          status={runtimeStatus === 'running' ? 'running' : desiredState}
        />
      </div>

      <div className="kpi-grid">
        <KpiCard label="Tổng bản ghi" value={totalRealRecords} />
        <KpiCard
          label="Nguồn hoạt động"
          value={`${enabledCount}/${realSources.length}`}
        />
      </div>

      {snapshot.error && (
        <ErrorBanner
          code={snapshot.error.code}
          message={snapshot.error.message}
        />
      )}
      {errorMessage && <ErrorBanner message={errorMessage} />}

      <div className="action-row">
        <button
          type="button"
          className="btn btn-primary"
          style={{ flex: 1 }}
          disabled={isBusy}
          onClick={() => {
            void handleEngineAction(() => runCollectionNow());
          }}
        >
          Thu thập ngay
        </button>
        {desiredState === 'running' ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={() => {
              void handleEngineAction(pauseCollection);
            }}
          >
            Tạm dừng
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={() => {
              void handleEngineAction(
                desiredState === 'paused' ? resumeCollection : startCollection,
              );
            }}
          >
            {desiredState === 'paused' ? 'Tiếp tục' : 'Bắt đầu'}
          </button>
        )}
      </div>

      <button
        type="button"
        className="btn btn-secondary btn-block"
        onClick={() => {
          void handleOpenDashboard();
        }}
      >
        Mở bảng điều khiển
      </button>
    </main>
  );
};
