import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  runMockCollection,
  stopCollection,
} from '@/infrastructure/browser/runtime-client';
import type { MockScenarioParam } from '@/infrastructure/messaging';
import {
  APP_NAME,
  APP_VERSION,
} from '@/shared/constants/app';
import {
  formatBytes,
  formatDateTime,
  getSourcePresentation,
} from '../models/ui-models';
import {
  refreshExtensionState,
  type ExtensionSnapshot,
} from '../status-store';
import { toggleTheme, useTheme } from '../components/theme-store';
import { ErrorBanner, StatusPill } from '../components/ui-primitives';
import { ExistingDataAuditPanel } from '../components/existing-data-audit-panel';

export const SettingsScreen = ({
  snapshot,
}: {
  readonly snapshot: ExtensionSnapshot;
}) => {
  const theme = useTheme();
  const [scenario, setScenario] = useState<MockScenarioParam>('initial');
  const [isBusy, setIsBusy] = useState(false);
  const [devNotice, setDevNotice] = useState<string | null>(null);
  const [error, setError] = useState<StructuredError | null>(null);

  const handleStop = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    const response = await stopCollection();
    setIsBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  const handleRunMock = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setDevNotice(null);
    const response = await runMockCollection({ scenario, persist: true });
    setIsBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    const p = response.data.persistence;
    setDevNotice(
      p
        ? `Mock (${scenario}): +${p.inserted} mới, ${p.updated} cập nhật, ${p.unchanged} giữ nguyên.`
        : `Mock (${scenario}): trả về ${response.data.count} bản ghi.`,
    );
    await refreshExtensionState();
  };

  const estimate = snapshot.storageStats?.estimate;
  const storageText = estimate?.supported
    ? `${formatBytes(estimate.usageBytes)} / ${formatBytes(estimate.quotaBytes)}`
    : 'Không hỗ trợ';
  const mockCount = snapshot.storageStats?.recordsBySource['mock'] ?? 0;

  return (
    <>
      {error && <ErrorBanner code={error.code} message={error.message} />}

      <section className="surface-card">
        <h2 className="card-title">Cài đặt thu thập</h2>
        <div className="list-row">
          <div className="row-text">
            <span className="row-title">Giao diện</span>
            <span className="row-sub">
              {theme === 'dark' ? 'Chế độ tối' : 'Chế độ sáng'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={toggleTheme}
          >
            Đổi giao diện
          </button>
        </div>
        <div className="list-row">
          <div className="row-text">
            <span className="row-title">Dừng thu thập tự động</span>
            <span className="row-sub">Giữ nguyên toàn bộ dữ liệu đã lưu</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={() => {
              void handleStop();
            }}
          >
            Dừng hẳn
          </button>
        </div>
      </section>

      <section className="surface-card">
        <div className="card-header">
          <h2 className="card-title">Quản lý lưu trữ</h2>
          <StatusPill
            status={snapshot.storageStatus?.ready ? 'ready' : 'unavailable'}
          />
        </div>
        <dl className="kv-grid">
          <div className="kv-item">
            <dt>Phiên bản DB</dt>
            <dd>v{snapshot.storageStatus?.schemaVersion ?? 3}</dd>
          </div>
          <div className="kv-item">
            <dt>Dung lượng ước tính</dt>
            <dd>{storageText}</dd>
          </div>
          <div className="kv-item">
            <dt>Phiên bản bản ghi</dt>
            <dd>{snapshot.storageStats?.totalVersions ?? 0}</dd>
          </div>
          <div className="kv-item">
            <dt>Identity alias</dt>
            <dd>{snapshot.storageStats?.totalIdentities ?? 0}</dd>
          </div>
        </dl>
      </section>

      <ExistingDataAuditPanel />

      <section className="surface-card">
        <details className="disclosure">
          <summary>
            Nhật ký hoạt động ({snapshot.recentRuns.length})
          </summary>
          <div className="disclosure-body">
            {snapshot.recentRuns.length === 0 ? (
              <p className="row-sub">Chưa có nhật ký.</p>
            ) : (
              <div className="row-list">
                {snapshot.recentRuns.map((run) => (
                  <div key={run.runId} className="list-row">
                    <div className="row-text">
                      <span className="row-title">
                        {getSourcePresentation(run.sourceId).label} ({run.mode})
                      </span>
                      <span className="row-sub">
                        {formatDateTime(run.startedAt)} &middot;{' '}
                        {run.metrics.durationMs}ms &middot;{' '}
                        {run.metrics.requestCount} req
                      </span>
                    </div>
                    <StatusPill status={run.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>
      </section>

      <section className="surface-card">
        <details className="disclosure">
          <summary>Công cụ lập trình viên (Developer Tools)</summary>
          <div className="disclosure-body">
            <p className="row-sub">
              Dữ liệu mock tách biệt hoàn toàn khỏi thống kê thực (hiện có{' '}
              {mockCount} bản ghi mock trong DB).
            </p>
            <div className="field-group">
              <label htmlFor="dev-scenario" className="field-label">
                Kịch bản Mock
              </label>
              <select
                id="dev-scenario"
                className="select"
                value={scenario}
                onChange={(event) => {
                  const v = event.target.value;
                  if (
                    v === 'initial' ||
                    v === 'duplicate' ||
                    v === 'additional' ||
                    v === 'updated'
                  ) {
                    setScenario(v);
                  }
                }}
              >
                <option value="initial">Initial (A, B, C)</option>
                <option value="duplicate">Duplicate (A, B, C)</option>
                <option value="additional">Additional (A, B, C, D)</option>
                <option value="updated">Updated (A revised)</option>
              </select>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isBusy}
              onClick={() => {
                void handleRunMock();
              }}
            >
              Chạy kịch bản Mock
            </button>
            {devNotice && <div className="info-banner">{devNotice}</div>}
          </div>
        </details>
      </section>

      <section className="surface-card">
        <h2 className="card-title">Thông tin hệ thống</h2>
        <dl className="kv-grid">
          <div className="kv-item">
            <dt>Ứng dụng</dt>
            <dd>{snapshot.systemStatus?.name ?? APP_NAME}</dd>
          </div>
          <div className="kv-item">
            <dt>Phiên bản</dt>
            <dd>v{snapshot.systemStatus?.version ?? APP_VERSION}</dd>
          </div>
          <div className="kv-item">
            <dt>Môi trường</dt>
            <dd>Local (MV3)</dd>
          </div>
          <div className="kv-item">
            <dt>Cơ sở dữ liệu</dt>
            <dd>IndexedDB (Dexie)</dd>
          </div>
        </dl>
      </section>
    </>
  );
};
