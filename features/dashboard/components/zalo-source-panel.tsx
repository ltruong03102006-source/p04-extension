import { useState } from 'react';
import { requestDashboardRefresh } from '@/infrastructure/browser/live-record-refresh';
import type { StructuredError } from '@/core/errors';
import {
  getZaloStatus,
  discoverZaloGroups,
  removeZaloTarget,
  setZaloEnabled,
  upsertZaloTarget,
} from '@/infrastructure/browser/zalo-client';
import type { ZaloStatusData } from '@/infrastructure/messaging';
import { formatDateTime } from '../models/ui-models';
import { getZaloSourceStatus } from '../models/social-source-status';
import { ErrorBanner, StatusPill } from './ui-primitives';

export const ZaloSourcePanel = ({
  sourceState,
  liveStatus,
}: {
  readonly liveStatus?: ZaloStatusData | null | undefined;
  readonly sourceState?: { readonly enabled: boolean; readonly status: string } | undefined;
}) => {
  const [localStatus, setStatus] = useState<ZaloStatusData | null>(null);
  const status = liveStatus ?? localStatus;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);
  const [targetName, setTargetName] = useState('');
  const [targetId, setTargetId] = useState('');
  const [discoveredGroups,setDiscoveredGroups]=useState<readonly string[]>([]);
  const configuredEnabled = status?.enabled ?? sourceState?.enabled;
  const isEnabled = configuredEnabled ?? true;

  const refreshStatus = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await getZaloStatus();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleDiscover=async():Promise<void>=>{
    setBusy(true);setError(null);setInfoText(null);
    const result=await discoverZaloGroups();
    setBusy(false);
    if(!result.ok){setError(result.error);return;}
    setDiscoveredGroups(result.data.containerIds);
    if(result.data.containerIds.length===1){setTargetId(result.data.containerIds[0]??'');}
    setInfoText(result.data.containerIds.length>0?'Đã nhận diện ID nhóm đang chọn. Kiểm tra đúng nhóm, nhập tên rồi cấp quyền. Chỉ lưu khi khung tin nhắn xác minh trùng ID.':'Chưa nhận diện được nhóm đang mở. Mở đúng nhóm trên Zalo Web rồi thử lại.');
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
    setStatus(res.data); requestDashboardRefresh();
    setTargetId('');
    setTargetName('');
    setInfoText('Group added. Open it in Zalo Web to collect loaded messages.');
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
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleSetEnabled = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await setZaloEnabled(enabled);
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
        <StatusPill status={status ? getZaloSourceStatus(status, sourceState?.status === 'paused' ? 'paused' : null) : sourceState?.status ?? 'not_configured'} />
      </div>

      <dl className="kv-grid">
        <div className="kv-item">
          <dt>DOM Parser</dt>
          <dd>{status?.domParserStatus === 'available' ? 'Chờ xác minh khung tin nhắn của nhóm đã cấp quyền' : 'Đang kiểm tra'}</dd>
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

      <p className="row-sub">Tự quét tin nhắn đã tải khi khung tin nhắn và nhóm được cấp quyền khớp ID; không đọc hội thoại cá nhân hoặc nhóm chưa được duyệt.</p>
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
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>{void handleDiscover();}}>Nhận diện nhóm đang mở</button>
        {discoveredGroups.length>1 && <select className="select" aria-label="Nhóm Zalo đang mở" value={targetId} onChange={event=>setTargetId(event.target.value)}>
          <option value="">Chọn ID nhóm đang mở</option>
          {discoveredGroups.map(id=><option key={id} value={id}>{id}</option>)}
        </select>}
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
