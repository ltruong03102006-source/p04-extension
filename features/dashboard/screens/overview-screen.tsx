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
  const socialSources=snapshot.socialSources??[];
  const socialIds=new Set<string>(socialSources.map((s)=>s.sourceId));
  const sources=[...realSources.filter((s)=>!socialIds.has(s.sourceId)),...socialSources];
  const engineSourceIds = new Set(sources.map((s) => s.sourceId));
  const extraStorageSourceIds = Object.keys(
    snapshot.storageStats?.verifiedRecordsBySource ?? {},
  ).filter((id) => isRealSource(id) && !engineSourceIds.has(id));
  const allDisplaySources = [
    ...sources.map((src) => ({
      sourceId: src.sourceId,
      status: !src.enabled ? 'disabled' : snapshot.engineStatus && snapshot.engineStatus.desiredState !== 'running' ? 'paused' : src.status,
      count: snapshot.storageStats?.verifiedRecordsBySource[src.sourceId] ?? 0,
    })),
    ...extraStorageSourceIds.map((sourceId) => ({
      sourceId,
      status: 'unavailable',
      count: snapshot.storageStats?.verifiedRecordsBySource[sourceId] ?? 0,
    })),
  ];
  const activeSourceCount = sources.filter((s) => s.enabled).length;
  const totalRealRecords = computeRealRecordCount(
    snapshot.storageStats?.verifiedRecordsBySource,
  );
  const realRuns = snapshot.recentRuns.filter((run) =>
    isRealSource(run.sourceId),
  );
  const latestRunsBySource = new Map<string, (typeof realRuns)[number]>();
  for (const run of realRuns) {
    if (!latestRunsBySource.has(run.sourceId)) {
      latestRunsBySource.set(run.sourceId, run);
    }
  }
  const latestRealRuns = Array.from(latestRunsBySource.values());
  const recentInsertedCount = realRuns.slice(0,10)
    .reduce((sum, run) => sum + run.metrics.insertedCount, 0);

  const lastSuccessIso = sources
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
        <KpiCard label="Tổng bản ghi" value={totalRealRecords} hint="Dữ liệu đã xác minh" />
        <KpiCard label="Mới gần đây" value={recentInsertedCount} hint="10 lượt gần nhất" />
        <KpiCard
          label="Nguồn đã bật"
          value={`${activeSourceCount}/${sources.length}`}
          hint="Theo cấu hình"
        />
        <KpiCard label="Chờ xuất" value={pendingExport} hint="Sự kiện đủ điều kiện" />
        <KpiCard label="Chờ rà soát" value={snapshot.storageStats?.heldSocialCount ?? 0} hint="Dữ liệu social cũ" />
        <KpiCard label="Cách ly" value={snapshot.storageStats?.quarantineCount ?? 0} />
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
        {allDisplaySources.length === 0 ? (
          <EmptyState
            title="Chưa có nguồn thực"
            description="Kiểm tra kết nối với background worker."
          />
        ) : (
          <div className="row-list">
            {allDisplaySources.map((src) => {
              const meta = getSourcePresentation(src.sourceId);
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
                      <span className="row-sub">{src.count} bản ghi</span>
                    </div>
                  </div>
                  <StatusPill status={src.status} />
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
            {latestRealRuns.map((run) => {
              const meta = getSourcePresentation(run.sourceId);
              const inserted = run.metrics.insertedCount;
              const updated = run.metrics.updatedCount;
              const skipped = run.metrics.unchangedCount + run.metrics.duplicateCount;
              const failed = run.metrics.failedCount;
              const rejected = run.metrics.rejectedCount;
              const quarantined = run.metrics.quarantinedCount;
              return (
                <div key={run.runId} className="list-row">
                  <div className="row-text">
                    <span className="row-title">
                      {meta.label} &middot;{' '}
                      <span
                        style={{
                          color: inserted > 0 ? '#16a34a' : undefined,
                        }}
                      >
                        +{inserted} mới
                      </span>
                    </span>
                    <span className="row-sub">
                      {formatDateTime(run.startedAt)}
                      {updated > 0 ? ` · ${updated} cập nhật` : ''}
                      {skipped > 0 ? ` · ${skipped} trùng lặp` : ''}
                      {rejected > 0 ? ` · ${rejected} bị từ chối` : ''}
                      {quarantined > 0 ? ` · ${quarantined} cách ly` : ''}
                      {failed > 0 ? ` · ${failed} lỗi` : ''}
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
