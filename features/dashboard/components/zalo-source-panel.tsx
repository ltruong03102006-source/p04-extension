import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  getZaloStatus,
  removeZaloTarget,
  upsertZaloTarget,
} from '@/infrastructure/browser/zalo-client';
import type { ZaloStatusData } from '@/infrastructure/messaging';
import { formatDateTime } from '../models/ui-models';
import { ErrorBanner, StatusPill } from './ui-primitives';

export const ZaloSourcePanel = () => {
  const [status, setStatus] = useState<ZaloStatusData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);
  const [targetName, setTargetName] = useState('');
  const [targetId, setTargetId] = useState('');

  const refreshStatus = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await getZaloStatus();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
  };

  const handleAddTarget = async (): Promise<void> => {
    if (targetId.trim().length === 0 || targetName.trim().length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await upsertZaloTarget({
      containerId: targetId.trim(),
      displayName: targetName.trim(),
      enabled: true,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
    setTargetId('');
    setTargetName('');
    setInfoText('Đã thêm nhóm vào danh sách cấu hình, chờ xác minh danh tính trước khi thu thập.');
  };

  const handleRemoveTarget = async (containerId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await removeZaloTarget(containerId);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
  };

  return (
    <section className="surface-card">
      <div className="card-header">
        <div className="row-main">
          <span
            className="source-avatar"
            style={{ backgroundColor: '#0068ff' }}
          >
            ZL
          </span>
          <div className="row-text">
            <span className="row-title">Zalo</span>
            <span className="row-sub">
              {status
                ? `${status.verifiedRecordCount} tin nhắn đã xác minh · ${status.targets.length} nhóm`
                : 'Bấm Làm mới để tải trạng thái thực tế'}
            </span>
          </div>
        </div>
        <StatusPill status={status?.enabled === false ? "disabled" : "waiting"} />
      </div>

      <dl className="kv-grid">
        <div className="kv-item">
          <dt>DOM Parser</dt>
          <dd>Chưa xác minh danh tính nhóm và tin nhắn</dd>
        </div>
        <div className="kv-item">
          <dt>Official OA API</dt>
          <dd>Chưa khả dụng cho nhóm</dd>
        </div>
        <div className="kv-item">
          <dt>Thành công gần nhất</dt>
          <dd>{formatDateTime(status?.lastSuccessfulAt ?? null)}</dd>
        </div>
      </dl>

      <p className="row-sub">Chế độ chẩn đoán: chưa lưu tin nhắn Zalo vào cơ sở dữ liệu.</p>
      {error && <ErrorBanner code={error.code} message={error.message} />}
      {infoText && <p className="row-sub">{infoText}</p>}

      <div className="action-row">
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
          href="https://chat.zalo.me/"
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary"
        >
          Mở Zalo Web
        </a>
      </div>

      <div className="field-group">
        <span className="field-label">Thêm nhóm Zalo được phép</span>
        <input
          type="text"
          className="input"
          placeholder="Tên nhóm"
          value={targetName}
          onChange={(event) => setTargetName(event.target.value)}
        />
        <input
          type="text"
          className="input"
          placeholder="Group ID"
          value={targetId}
          onChange={(event) => setTargetId(event.target.value)}
        />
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
          Thêm nhóm
        </button>
      </div>

      {(status?.targets ?? []).length > 0 && (
        <div className="row-list">
          {(status?.targets ?? []).map((target) => (
            <div key={target.containerId} className="list-row">
              <div className="row-text">
                <span className="row-title">{target.displayName}</span>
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
