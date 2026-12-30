import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  backfillOutboxEvents,
  exportNow,
  retryFailedDeliveries,
} from '@/infrastructure/browser/runtime-client';
import { formatDateTime } from '../models/ui-models';
import {
  refreshExtensionState,
  type ExtensionSnapshot,
} from '../status-store';
import {
  EmptyState,
  ErrorBanner,
  KpiCard,
  StatusPill,
} from '../components/ui-primitives';

export const ExportScreen = ({
  snapshot,
}: {
  readonly snapshot: ExtensionSnapshot;
}) => {
  const [sourceId, setSourceId] = useState('all');
  const [format, setFormat] = useState<'json' | 'jsonl'>('json');
  const [mode, setMode] = useState<'incremental' | 'snapshot'>('incremental');
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<StructuredError | null>(null);

  const overview = snapshot.deliveryOverview;

  const handleExport = async (
    overrideMode?: 'incremental' | 'snapshot' | 'replay',
  ): Promise<void> => {
    const activeMode = overrideMode ?? mode;
    setIsBusy(true);
    setError(null);
    setMessage(null);
    const response = await exportNow({
      format,
      mode: activeMode,
      ...(sourceId !== 'all' ? { sourceId } : {}),
    });
    setIsBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    if (response.data.error) setError(response.data.error);
    else if (response.data.batch?.status === 'processing') setMessage(`Đang tải file (${response.data.batch.recordCount} mục). Chưa xác nhận hoàn tất.`);
    else setMessage(response.data.exportedCount > 0
      ? `Đã xuất ${response.data.exportedCount} ${activeMode === 'snapshot' ? 'bản ghi' : 'sự kiện'} (${format.toUpperCase()}).`
      : 'Không có dữ liệu đủ điều kiện để xuất.');
    await refreshExtensionState();
  };

  const handleRetryFailed = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setMessage(null);
    const response = await retryFailedDeliveries(format);
    setIsBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    if (response.data.error) setError(response.data.error);
    else if (response.data.batch?.status === 'processing') setMessage('Đang tải lại file; chưa xác nhận hoàn tất.');
    else setMessage(`Đã xuất lại ${response.data.exportedCount} sự kiện.`);
    await refreshExtensionState();
  };

  const handleBackfill = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setMessage(null);
    const response = await backfillOutboxEvents();
    setIsBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    setMessage(
      `Đã đồng bộ outbox: quét ${response.data.scanned}, tạo mới ${response.data.created}, bỏ qua ${response.data.skipped}.`,
    );
    await refreshExtensionState();
  };

  return (
    <>
      <div className="kpi-grid">
        <KpiCard label="Chờ xuất" value={overview?.pendingCount ?? 0} />
        <KpiCard label="Đã xuất" value={overview?.deliveredCount ?? 0} />
        <KpiCard label="Lỗi" value={overview?.failedCount ?? 0} />
        <KpiCard label="Tổng sự kiện" value={overview?.totalEvents ?? 0} />
        <KpiCard label="Đang tải file" value={overview?.processingCount ?? 0} />
      </div>

      <section className="surface-card">
        <h2 className="card-title">Xuất dữ liệu</h2>

        <div className="field-group">
          <label htmlFor="export-source" className="field-label">
            Nguồn dữ liệu
          </label>
          <select
            id="export-source"
            className="select"
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
          >
            <option value="all">Tất cả nguồn</option>
            <option value="cafef">CafeF</option>
            <option value="fireant">FireAnt</option>
            <option value="24hmoney">24HMoney</option>
            <option value="facebook">Facebook</option>
            <option value="telegram">Telegram</option>
            <option value="zalo">Zalo</option>
          </select>
        </div>

        <div className="kv-grid">
          <div className="field-group">
            <label htmlFor="export-format" className="field-label">
              Định dạng
            </label>
            <select
              id="export-format"
              className="select"
              value={format}
              onChange={(event) =>
                setFormat(event.target.value === 'jsonl' ? 'jsonl' : 'json')
              }
            >
              <option value="json">JSON</option>
              <option value="jsonl">JSONL</option>
            </select>
          </div>
          <div className="field-group">
            <label htmlFor="export-mode" className="field-label">
              Phạm vi
            </label>
            <select
              id="export-mode"
              className="select"
              value={mode}
              onChange={(event) =>
                setMode(
                  event.target.value === 'snapshot'
                    ? 'snapshot'
                    : 'incremental',
                )
              }
            >
              <option value="incremental">Chỉ dữ liệu mới</option>
              <option value="snapshot">Toàn bộ dữ liệu đủ điều kiện</option>
            </select>
          </div>
        </div>

        {message && <div className="info-banner">{message}</div>}
        {error && <ErrorBanner code={error.code} message={error.message} />}

        <div className="action-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={isBusy}
            onClick={() => {
              void handleExport();
            }}
          >
            {isBusy ? 'Đang xuất...' : 'Xuất file ngay'}
          </button>
          {(overview?.failedCount ?? 0) > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isBusy}
              onClick={() => {
                void handleRetryFailed();
              }}
            >
              Thử lại lỗi
            </button>
          )}
        </div>
      </section>

      <section className="surface-card">
        <div className="card-header">
          <h2 className="card-title">Lịch sử xuất file</h2>
          <span className="row-sub">
            Gần nhất: {formatDateTime(overview?.lastExportAt ?? null)}
          </span>
        </div>
        {!overview || overview.recentBatches.length === 0 ? (
          <EmptyState
            title="Chưa có lịch sử xuất"
            description="Các lần xuất JSON/JSONL sẽ hiển thị tại đây."
          />
        ) : (
          <div className="row-list">
            {overview.recentBatches.map((batch) => (
              <div key={batch.batchId} className="list-row">
                <div className="row-text">
                  <span className="row-title">
                    {batch.recordCount} {batch.mode==='snapshot'?'bản ghi':'sự kiện'} &middot;{' '}
                    {batch.format.toUpperCase()}
                  </span>
                  <span className="row-sub">
                    {formatDateTime(batch.createdAt)} &middot;{' '}
                    {batch.mode === 'incremental'
                      ? 'Mới'
                      : batch.mode === 'snapshot'
                        ? 'Toàn bộ'
                        : 'Phát lại'}
                  </span>
                </div>
                <StatusPill status={batch.status} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="surface-card">
        <details className="disclosure">
          <summary>Công cụ nâng cao</summary>
          <div className="disclosure-body">
            <p className="row-sub">
              Phát lại sự kiện hoặc đồng bộ lại outbox từ lịch sử phiên bản hiện
              có. Không làm thay đổi trạng thái giao nhận đã xác nhận.
            </p>
            <div className="action-row">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isBusy}
                onClick={() => {
                  void handleExport('replay');
                }}
              >
                Phát lại sự kiện (Replay)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isBusy}
                onClick={() => {
                  void handleBackfill();
                }}
              >
                Đồng bộ Outbox
              </button>
            </div>
          </div>
        </details>
      </section>
    </>
  );
};
