import { useState } from 'react';
import { requestDashboardRefresh } from '@/infrastructure/browser/live-record-refresh';
import type { StructuredError } from '@/core/errors';
import {
  getFacebookStatus,
  removeFacebookTarget,
  setFacebookEnabled,
  upsertFacebookTarget,
} from '@/infrastructure/browser/facebook-client';
import type { FacebookStatusData } from '@/infrastructure/messaging';
import { formatDateTime } from '../models/ui-models';
import { getFacebookSourceStatus } from '../models/social-source-status';
import { ErrorBanner, StatusPill } from './ui-primitives';

export const FacebookSourcePanel = ({
  sourceState,
  liveStatus,
}: {
  readonly liveStatus?: FacebookStatusData | null | undefined;
  readonly sourceState?: { readonly enabled: boolean; readonly status: string } | undefined;
}) => {
  const [localStatus, setStatus] = useState<FacebookStatusData | null>(null);
  const status = liveStatus ?? localStatus;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const [targetName, setTargetName] = useState('');
  const [targetId, setTargetId] = useState('');
  const [targetType, setTargetType] = useState<'page' | 'group'>('group');
  const configuredEnabled = status?.enabled ?? sourceState?.enabled;
  const isEnabled = configuredEnabled ?? true;

  const refreshStatus = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await getFacebookStatus();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleAddTarget = async (): Promise<void> => {
    if (targetId.trim().length === 0 || targetName.trim().length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await upsertFacebookTarget({
      containerId: targetId.trim(),
      containerType: targetType,
      displayName: targetName.trim(),
      enabled: true,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
    setTargetId('');
    setTargetName('');
    setInfoText(
      'Đã thêm Page/Group. Extension sẽ tự thu thập khi bạn mở trang hoặc nhóm đó trên Facebook.',
    );
  };

  const handleRemoveTarget = async (containerId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await removeFacebookTarget(containerId);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleSetEnabled = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await setFacebookEnabled(enabled);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  return (
    <section className="surface-card">
      <div className="card-header">
        <div className="row-main">
          <span
            className="source-avatar"
            style={{ backgroundColor: '#1877f2' }}
          >
            FB
          </span>
          <div className="row-text">
            <span className="row-title">Facebook</span>
            <span className="row-sub">
              {status
                ? `${status.verifiedRecordCount} bản ghi đã xác minh · ${status.targets.length} target`
                : 'Bấm Làm mới để tải trạng thái thực tế'}
            </span>
          </div>
        </div>
        <StatusPill status={status ? getFacebookSourceStatus(status, sourceState?.status === 'paused' ? 'paused' : null) : sourceState?.status ?? 'not_configured'} />
      </div>

      <dl className="kv-grid">
        <div className="kv-item">
          <dt>Official API</dt>
          <dd>Chưa khả dụng</dd>
        </div>
        <div className="kv-item">
          <dt>Phương thức</dt>
          <dd>Web Collection (DOM)</dd>
        </div>
        <div className="kv-item">
          <dt>Thành công gần nhất</dt>
          <dd>{formatDateTime(status?.lastSuccessfulAt ?? null)}</dd>
        </div>
      </dl>

      {error && <ErrorBanner code={error.code} message={error.message} />}
      {infoText && <p className="row-sub">{infoText}</p>}

      <div className="action-row">
        <button type="button" className="btn btn-secondary" disabled={busy || configuredEnabled === undefined} onClick={() => { void handleSetEnabled(!isEnabled); }}>{isEnabled ? 'Tắt nguồn' : 'Bật nguồn'}</button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            void refreshStatus();
          }}
        >
          {busy ? 'Đang tải...' : 'Làm mới'}
        </button>
        <a
          href="https://www.facebook.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary"
        >
          Mở Facebook
        </a>
      </div>

      <div className="field-group">
        <span className="field-label">Thêm Page / Group được phép</span>
        <input
          type="text"
          className="input"
          placeholder="Tên hiển thị"
          value={targetName}
          onChange={(event) => setTargetName(event.target.value)}
        />
        <input
          type="text"
          className="input"
          placeholder="Group ID hoặc Page username"
          value={targetId}
          onChange={(event) => setTargetId(event.target.value)}
        />
        <select
          className="select"
          value={targetType}
          onChange={(event) =>
            setTargetType(event.target.value === 'page' ? 'page' : 'group')
          }
        >
          <option value="group">Group</option>
          <option value="page">Page</option>
        </select>
        <button
          type="button"
          className="btn btn-primary"
          disabled={
            busy ||
            targetId.trim().length === 0 ||
            targetName.trim().length === 0
          }
          onClick={() => {
            void handleAddTarget();
          }}
        >
          Thêm target
        </button>
      </div>

      {(status?.targets ?? []).length > 0 && (
        <div className="row-list">
          {(status?.targets ?? []).map((target) => (
            <div key={target.containerId} className="list-row">
              <div className="row-text">
                <span className="row-title">
                  {target.displayName} ({target.containerType})
                </span>
                <span className="row-sub">
                  {target.containerId} · {target.permissionStatus}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  void handleRemoveTarget(target.containerId);
                }}
              >
                Xóa
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
