import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  pauseCollection,
  resumeCollection,
  runCollectionNow,
  startCollection,
} from '@/infrastructure/browser/runtime-client';
import {
  computeRealRecordCount,
  formatDateTime,
  getSourcePresentation,
  isRealSource,
  isTodayIso,
  type NavTab,
} from '../models/ui-models';
import {
  refreshExtensionState,
  type ExtensionSnapshot,
} from '../status-store';
import {
  EmptyState,
  ErrorBanner,
  KpiCard,
  LoadingSkeleton,
  StatusPill,
} from '../components/ui-primitives';

interface OverviewScreenProps {
  readonly snapshot: ExtensionSnapshot;
  readonly onNavigate: (tab: NavTab) => void;
}

export const OverviewScreen = ({
  snapshot,
  onNavigate,
}: OverviewScreenProps) => {
  const [isBusy, setIsBusy] = useState(false);
  const [actionError, setActionError] = useState<StructuredError | null>(null);

  const realSources = (snapshot.engineStatus?.sources ?? []).filter((s) =>
    isRealSource(s.sourceId),
  );
  const activeSourceCount = realSources.filter((s) => s.enabled).length;
  const totalRealRecords = computeRealRecordCount(
    snapshot.storageStats?.recordsBySource,
  );
  const realRuns = snapshot.recentRuns.filter((run) =>
    isRealSource(run.sourceId),
  );
  const newTodayCount = realRuns
    .filter((run) => isTodayIso(run.startedAt))
    .reduce((sum, run) => sum + run.metrics.insertedCount, 0);

  const lastSuccessIso = realSources
    .map((s) => s.lastSuccessfulRunAt)
    .filter((v): v is string => v !== null)
    .sort()
    .at(-1) ?? null;

  const desiredState = snapshot.engineStatus?.desiredState ?? 'stopped';
  const runtimeStatus = snapshot.engineStatus?.runtimeStatus ?? 'idle';
  const pendingExport = snapshot.deliveryOverview?.pendingCount ?? 0;

  const runAction = async (
    action: () => ReturnType<typeof startCollection>,
  ): Promise<void> => {
    setIsBusy(true);
    setActionError(null);
    const response = await action();
    setIsBusy(false);
    if (!response.ok) {
      setActionError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  if (snapshot.phase === 'idle' || (snapshot.phase === 'loading' && !snapshot.systemStatus)) {
    return (
      <div className="surface-card">
        <LoadingSkeleton />
      </div>
    );
  }

  return (
    <>
      {snapshot.error && (
        <ErrorBanner
          code={snapshot.error.code}
          message={snapshot.error.message}
        />
      )}
      {actionError && (
        <ErrorBanner code={actionError.code} message={actionError.message} />
      )}

      <div className="kpi-grid">
        <KpiCard label="Tổng bản ghi" value={totalRealRecords} hint="Dữ liệu thực" />
        <KpiCard label="Mới hôm nay" value={newTodayCount} hint="Đã thu thập" />
        <KpiCard
          label="Nguồn hoạt động"
          value={`${activeSourceCount}/${realSources.length}`}
          hint="Đã bật"
        />
        <KpiCard label="Chờ xuất" value={pendingExport} hint="Outbox" />
      </div>

      <section className="surface-card">
        <div className="card-header">
          <h2 className="card-title">Trạng thái thu thập</h2>
          <StatusPill
            status={runtimeStatus === 'running' ? 'running' : desiredState}
          />
        </div>
        <dl className="kv-grid">
          <div className="kv-item">
            <dt>Thành công gần nhất</dt>
            <dd>{formatDateTime(lastSuccessIso)}</dd>
          </div>
          <div className="kv-item">
            <dt>Lịch chạy tiếp theo</dt>
            <dd>{formatDateTime(snapshot.engineStatus?.nextScheduledAt ?? null)}</dd>
          </div>
        </dl>
        <div className="action-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={isBusy}
            onClick={() => {
              void runAction(() => runCollectionNow());
            }}
          >
            {isBusy ? 'Đang xử lý...' : 'Thu thập ngay'}
          </button>
          {desiredState === 'running' ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isBusy}
              onClick={() => {
                void runAction(pauseCollection);
              }}
            >
              Tạm dừng
            </button>
          ) : desiredState === 'paused' ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isBusy}
              onClick={() => {
                void runAction(resumeCollection);
              }}
            >
              Tiếp tục
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isBusy}
              onClick={() => {
                void runAction(startCollection);
              }}
            >
              Bắt đầu tự động
            </button>
          )}
        </div>
      </section>

      <section className="surface-card">
        <div className="card-header">
          <h2 className="card-title">Nguồn dữ liệu</h2>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onNavigate('sources')}
          >
            Xem tất cả
          </button>
        </div>
        {realSources.length === 0 ? (
          <EmptyState
            title="Chưa có nguồn thực"
            description="Kiểm tra kết nối với background worker."
          />
        ) : (
          <div className="row-list">
            {realSources.map((src) => {
              const meta = getSourcePresentation(src.sourceId);
              const count =
                snapshot.storageStats?.recordsBySource[src.sourceId] ?? 0;
              return (
                <div key={src.sourceId} className="list-row">
                  <div className="row-main">
                    <span
                      className="source-avatar"
                      style={{ backgroundColor: meta.accent }}
                    >
                      {meta.shortLabel}
                    </span>
                    <div className="row-text">
                      <span className="row-title">{meta.label}</span>
                      <span className="row-sub">{count} bản ghi</span>
                    </div>
                  </div>
                  <StatusPill status={src.enabled ? src.status : 'disabled'} />
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="surface-card">
        <div className="card-header">
          <h2 className="card-title">Hoạt động gần đây</h2>
        </div>
        {realRuns.length === 0 ? (
          <EmptyState
            title="Chưa có hoạt động"
            description="Bấm Thu thập ngay để bắt đầu lấy dữ liệu mới."
          />
        ) : (
          <div className="row-list">
            {realRuns.slice(0, 5).map((run) => {
              const meta = getSourcePresentation(run.sourceId);
              return (
                <div key={run.runId} className="list-row">
                  <div className="row-text">
                    <span className="row-title">
                      {meta.label} &middot; +{run.metrics.insertedCount} mới
                    </span>
                    <span className="row-sub">
                      {formatDateTime(run.startedAt)}
                      {run.metrics.updatedCount > 0
                        ? ` · ${run.metrics.updatedCount} cập nhật`
                        : ''}
                    </span>
                  </div>
                  <StatusPill status={run.status} />
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
};
