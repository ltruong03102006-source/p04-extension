import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  connectFireAntAuth,
  disconnectFireAntAuth,
  runCollectionNow,
  updateSourceEnabled,
} from '@/infrastructure/browser/runtime-client';
import {
  formatDateTime,
  getContentTypeLabel,
  getSourcePresentation,
  isRealSource,
} from '../models/ui-models';
import {
  refreshExtensionState,
  type ExtensionSnapshot,
} from '../status-store';
import {
  EmptyState,
  ErrorBanner,
  StatusPill,
} from '../components/ui-primitives';
import { SocialDashboardSection } from '../components/social-dashboard-section';

export const SourcesScreen = ({
  snapshot,
}: {
  readonly snapshot: ExtensionSnapshot;
}) => {
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [error, setError] = useState<StructuredError | null>(null);
  const [token, setToken] = useState('');
  const [scheme, setScheme] = useState<'Bearer' | 'Custom'>('Bearer');
  const [authBusy, setAuthBusy] = useState(false);

  const realSources = (snapshot.engineStatus?.sources ?? []).filter((src) =>
    isRealSource(src.sourceId),
  );
  const descriptorsById = new Map(
    snapshot.sources.map((descriptor) => [descriptor.id, descriptor]),
  );

  const handleToggle = async (
    sourceId: string,
    enabled: boolean,
  ): Promise<void> => {
    setBusySourceId(sourceId);
    setError(null);
    const response = await updateSourceEnabled(sourceId, enabled);
    setBusySourceId(null);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  const handleRunSource = async (sourceId: string): Promise<void> => {
    setBusySourceId(sourceId);
    setError(null);
    const response = await runCollectionNow(sourceId);
    setBusySourceId(null);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  const handleConnectFireAnt = async (): Promise<void> => {
    setAuthBusy(true);
    setError(null);
    const response = await connectFireAntAuth({ token, scheme });
    setAuthBusy(false);
    setToken('');
    if (!response.ok) {
      setError(response.error);
      return;
    }
    if (response.data.lastError) {
      setError(response.data.lastError);
    }
    await refreshExtensionState();
  };

  const handleDisconnectFireAnt = async (): Promise<void> => {
    setAuthBusy(true);
    setError(null);
    const response = await disconnectFireAntAuth();
    setAuthBusy(false);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  return (
    <>
      {error && <ErrorBanner code={error.code} message={error.message} />}
      {realSources.length === 0 && <EmptyState title="Chưa có nguồn tin tức" description="Danh sách nguồn sẽ hiển thị sau khi background worker sẵn sàng." />}

      {realSources.map((src) => {
        const meta = getSourcePresentation(src.sourceId);
        const descriptor = descriptorsById.get(src.sourceId);
        const recordCount =
          snapshot.storageStats?.verifiedRecordsBySource[src.sourceId] ?? 0;
        const recentNew = snapshot.recentRuns
          .filter((r) => r.sourceId === src.sourceId)
          .slice(0, 1)
          .reduce((sum, r) => sum + r.metrics.insertedCount, 0);
        const types = descriptor?.capabilities.contentTypes ?? ['news'];
        const isBusy = busySourceId === src.sourceId;
        const isSocialSource =
          src.sourceId === 'telegram' ||
          src.sourceId === 'facebook' ||
          src.sourceId === 'zalo';

        return (
          <section key={src.sourceId} className="surface-card">
            <div className="card-header">
              <div className="row-main">
                <span
                  className="source-avatar"
                  style={{ backgroundColor: meta.accent }}
                >
                  {meta.shortLabel}
                </span>
                <div className="row-text">
                  <span className="row-title">{meta.label}</span>
                  <span className="row-sub">
                    {recordCount} bản ghi &middot; +{recentNew} ở lượt gần nhất
                  </span>
                </div>
              </div>
              <StatusPill status={!src.enabled ? 'disabled' : snapshot.engineStatus && snapshot.engineStatus.desiredState !== 'running' ? 'paused' : src.status} />
            </div>

            <p className="row-sub">{meta.description}</p>

            <dl className="kv-grid">
              <div className="kv-item">
                <dt>Loại dữ liệu</dt>
                <dd>{types.map(getContentTypeLabel).join(', ')}</dd>
              </div>
              <div className="kv-item">
                <dt>Thành công gần nhất</dt>
                <dd>{formatDateTime(src.lastSuccessfulRunAt)}</dd>
              </div>
            </dl>

            {src.lastError && (
              <ErrorBanner
                code={src.lastError.code}
                message={src.lastError.message}
              />
            )}

            <div className="action-row">
              {!isSocialSource && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isBusy}
                  onClick={() => {
                    void handleToggle(src.sourceId, !src.enabled);
                  }}
                >
                  {src.enabled ? 'Tắt nguồn' : 'Bật nguồn'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={isBusy || !src.enabled}
                onClick={() => {
                  void handleRunSource(src.sourceId);
                }}
              >
                {isBusy ? 'Đang chạy...' : 'Thu thập nguồn'}
              </button>
            </div>

            {src.sourceId === 'fireant' && (
              <details className="disclosure">
                <summary>Xác thực API FireAnt (tùy chọn)</summary>
                <div className="disclosure-body">
                  <dl className="kv-grid">
                    <div className="kv-item">
                      <dt>Trạng thái</dt>
                      <dd>
                        <StatusPill
                          status={snapshot.fireAntAuth?.status ?? 'disconnected'}
                        />
                      </dd>
                    </div>
                    <div className="kv-item">
                      <dt>Hết hạn</dt>
                      <dd>
                        {formatDateTime(
                          snapshot.fireAntAuth?.expiresAt ?? null,
                        )}
                      </dd>
                    </div>
                    <div className="kv-item">
                      <dt>Quyền khả dụng</dt>
                      <dd>
                        {(
                          snapshot.fireAntAuth?.availableCapabilities ?? [
                            'news',
                          ]
                        ).join(', ')}
                      </dd>
                    </div>
                    <div className="kv-item">
                      <dt>Cơ chế xác thực</dt>
                      <dd>{snapshot.fireAntAuth?.scheme ?? 'Chưa thiết lập'}</dd>
                    </div>
                  </dl>

                  <div className="field-group">
                    <label
                      htmlFor="fireant-scheme"
                      className="field-label"
                    >
                      Phương thức xác thực
                    </label>
                    <select
                      id="fireant-scheme"
                      className="select"
                      value={scheme}
                      onChange={(event) => {
                        setScheme(
                          event.target.value === 'Custom'
                            ? 'Custom'
                            : 'Bearer',
                        );
                      }}
                    >
                      <option value="Bearer">Bearer Token</option>
                      <option value="Custom">Header tùy chỉnh</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label
                      htmlFor="fireant-token"
                      className="field-label"
                    >
                      API Token được cấp quyền
                    </label>
                    <input
                      id="fireant-token"
                      type="password"
                      className="input"
                      autoComplete="off"
                      placeholder="Nhập token (không hiển thị lại sau khi lưu)"
                      value={token}
                      onChange={(event) => setToken(event.target.value)}
                    />
                  </div>

                  <div className="action-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={authBusy || token.trim().length === 0}
                      onClick={() => {
                        void handleConnectFireAnt();
                      }}
                    >
                      Xác minh &amp; Kết nối
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={authBusy}
                      onClick={() => {
                        void handleDisconnectFireAnt();
                      }}
                    >
                      Ngắt kết nối
                    </button>
                  </div>
                </div>
              </details>
            )}
          </section>
        );
      })}

      <SocialDashboardSection
        recordsBySource={snapshot.storageStats?.verifiedRecordsBySource ?? {}}
        sourceStates={snapshot.socialSources ?? []}
        sourceDetails={snapshot.socialDetails}
      />
    </>
  );
};
