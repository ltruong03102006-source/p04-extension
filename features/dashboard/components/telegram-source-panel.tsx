import { useState } from 'react';
import { requestDashboardRefresh } from '@/infrastructure/browser/live-record-refresh';
import type { StructuredError } from '@/core/errors';
import {
  getTelegramStatus,
  removeTelegramTarget,
  removeTelegramToken,
  runTelegramNow,
  saveTelegramToken,
  setTelegramEnabled,
  setTelegramMethod,
  setTelegramAutoComments,
  testTelegramConnection,
  upsertTelegramTarget,
} from '@/infrastructure/browser/telegram-client';
import type {
  TelegramMethodPreference,
  TelegramStatusData,
} from '@/infrastructure/messaging';
import { formatDateTime } from '../models/ui-models';
import { getTelegramSourceStatus } from '../models/social-source-status';
import { ErrorBanner, StatusPill } from './ui-primitives';

const getApiStateLabel = (state: TelegramStatusData['apiConnectionState']): string => {
  if (state === 'connected') {
    return 'Đã kết nối';
  }
  if (state === 'invalid_token') {
    return 'Token không hợp lệ';
  }
  if (state === 'access_restricted') {
    return 'Bị hạn chế quyền';
  }
  if (state === 'rate_limited') {
    return 'Giới hạn tần suất';
  }
  if (state === 'error') {
    return 'Lỗi kết nối';
  }
  return 'Chưa cấu hình';
};

export const TelegramSourcePanel = ({
  sourceState,
  liveStatus,
}: {
  readonly liveStatus?: TelegramStatusData | null | undefined;
  readonly sourceState?: { readonly enabled: boolean; readonly status: string } | undefined;
}) => {
  const [localStatus, setStatus] = useState<TelegramStatusData | null>(null);
  const status = liveStatus ?? localStatus;
  const [panelTab, setPanelTab] = useState<'overview' | 'config'>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);

  const [targetName, setTargetName] = useState('');
  const [targetId, setTargetId] = useState('');
  const [targetType, setTargetType] = useState<'channel' | 'group' | 'thread'>('channel');
  const [parentContainerId, setParentContainerId] = useState('');
  const [parentExternalId, setParentExternalId] = useState('');
  const [targetMethod, setTargetMethod] = useState<'official-api' | 'dom' | 'public-preview'>(
    'dom',
  );
  const configuredEnabled = status?.enabled ?? sourceState?.enabled;
  const isEnabled = configuredEnabled ?? true;

  const refreshStatus = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await getTelegramStatus();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleMethodChange = async (
    nextMethod: TelegramMethodPreference,
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await setTelegramMethod(nextMethod);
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
    const res = await setTelegramEnabled(enabled);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
  };

  const handleSaveToken = async (): Promise<void> => {
    if (tokenInput.trim().length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await saveTelegramToken(tokenInput.trim());
    setBusy(false);
    setTokenInput('');
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
    setInfoText(
      'Đã lưu token trong phiên làm việc (chrome.storage.session). Có thể cần nhập lại khi khởi động lại Chrome.',
    );
  };

  const handleRemoveToken = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await removeTelegramToken();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
    setInfoText('Đã xóa Bot Token khỏi phiên làm việc.');
  };

  const handleTestConnection = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await testTelegramConnection();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data.connected) {
      setInfoText(
        `Kết nối thành công: ${res.data.botName ?? 'Bot'}${res.data.botUsername ? ` (@${res.data.botUsername})` : ''}.`,
      );
    } else if (res.data.error) {
      setError(res.data.error);
    }
    await refreshStatus();
  };

  const handleRunNow = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await runTelegramNow();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setInfoText(
      res.data.domScanRequested ? 'Đã yêu cầu quét các tab Telegram được cấp quyền. Làm mới để xem số bản ghi đã lưu.' : `Đã nhận ${res.data.receivedCount} bản ghi · Thêm mới: ${res.data.insertedCount} · Cập nhật: ${res.data.updatedCount} · Lỗi: ${res.data.failedCount}.`,
    );
    await refreshStatus();
  };

  const handleAddTarget = async (): Promise<void> => {
    if (targetId.trim().length === 0 || targetName.trim().length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await upsertTelegramTarget({
      containerId: targetId.trim(),
      containerType: targetType,
      displayName: targetName.trim(),
      enabled: true,
      preferredMethod: targetType === 'thread' ? 'dom' : targetMethod,
      ...(targetType === 'thread' ? { parentContainerId: parentContainerId.trim(), parentExternalId: parentExternalId.trim() } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data); requestDashboardRefresh();
    setTargetId('');
    setTargetName('');
    setParentContainerId('');
    setParentExternalId('');
    setInfoText(
      'Đã thêm target. Web DOM cần mở đúng nhóm; Bot API và Public Preview chạy theo lịch hoặc thu thập ngay.',
    );
  };

  const handleAutoComments = async (containerId:string, enabled:boolean):Promise<void> => {
    setBusy(true);
    setError(null);
    const res=await setTelegramAutoComments(containerId,enabled);
    setBusy(false);
    if(!res.ok){setError(res.error);return;}
    setStatus(res.data);requestDashboardRefresh();
  };

  const handleRemoveTarget = async (containerId: string): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await removeTelegramTarget(containerId);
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
            style={{ backgroundColor: '#0284c7' }}
          >
            TG
          </span>
          <div className="row-text">
            <span className="row-title">Telegram</span>
            <span className="row-sub">
              {status
                ? `${status.verifiedRecordCount} bản ghi đã xác minh · ${status.targets.length} target`
                : 'Bấm Làm mới để tải trạng thái thực tế'}
            </span>
          </div>
        </div>
        <StatusPill status={status ? getTelegramSourceStatus(status, sourceState?.status === 'paused' ? 'paused' : null) : sourceState?.status ?? 'not_configured'} />
      </div>

      <div className="action-row">
        <button type="button" className="btn btn-secondary" disabled={busy || configuredEnabled === undefined} onClick={() => { void handleSetEnabled(!isEnabled); }}>{isEnabled ? 'Tắt nguồn' : 'Bật nguồn'}</button>
        <button
          type="button"
          className={`btn ${panelTab === 'overview' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setPanelTab('overview')}
        >
          Tổng quan
        </button>
        <button
          type="button"
          className={`btn ${panelTab === 'config' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setPanelTab('config')}
        >
          Cấu hình
        </button>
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
      </div>

      {error && <ErrorBanner code={error.code} message={error.message} />}
      {infoText && <p className="row-sub">{infoText}</p>}

      {panelTab === 'overview' && (
        <>
          <dl className="kv-grid">
            <div className="kv-item">
              <dt>Kết nối Bot API</dt>
              <dd>
                {status ? getApiStateLabel(status.apiConnectionState) : 'Chưa tải'}
              </dd>
            </div>
            <div className="kv-item">
              <dt>Phương thức</dt>
              <dd>{status?.methodPreference ?? 'hybrid'}</dd>
            </div>
            <div className="kv-item">
              <dt>Bài đăng / Tin nhắn</dt>
              <dd>
                {status ? `${status.verifiedPostCount} / ${status.verifiedMessageCount}` : '0 / 0'}
              </dd>
            </div>
            <div className="kv-item">
              <dt>Thành công gần nhất</dt>
              <dd>{formatDateTime(status?.lastSuccessfulAt ?? null)}</dd>
            </div>
          </dl>

          {status?.lastError && (
            <ErrorBanner
              code={status.lastError.code}
              message={status.lastError.message}
            />
          )}

          <div className="action-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !status?.enabled || !(status.hasToken || status.targets.some(t=>t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom'&&(status.methodPreference==='dom'||status.methodPreference==='hybrid')))}
              onClick={() => {
                void handleRunNow();
              }}
            >
              Thu thập Telegram ngay
            </button>
            <a
              href="https://web.telegram.org/a/"
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary"
            >
              Mở Telegram Web
            </a>
          </div>
        </>
      )}

      {panelTab === 'config' && (
        <>
          <div className="field-group">
            <label htmlFor="tg-method" className="field-label">
              Phương thức thu thập
            </label>
            <select
              id="tg-method"
              className="select"
              disabled={busy}
              value={status?.methodPreference ?? 'hybrid'}
              onChange={(event) => {
                const value = event.target.value;
                if (
                  value === 'hybrid' ||
                  value === 'official-api' ||
                  value === 'dom' || value === 'public-preview'
                ) {
                  void handleMethodChange(value);
                }
              }}
            >
              <option value="hybrid">Hybrid (ưu tiên Official API)</option>
              <option value="official-api">Official Bot API</option>
              <option value="dom">Telegram Web A (DOM)</option>
              <option value="public-preview">Telegram Public Preview</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="tg-token" className="field-label">
              Bot Token ({status?.hasToken ? 'Đã lưu trong phiên' : 'Chưa lưu'})
            </label>
            <input
              id="tg-token"
              type={showToken ? 'text' : 'password'}
              className="input"
              placeholder="123456:ABC-DEF..."
              autoComplete="off"
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
            />
            <div className="action-row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowToken((prev) => !prev)}
              >
                {showToken ? 'Ẩn' : 'Hiện'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || tokenInput.trim().length === 0}
                onClick={() => {
                  void handleSaveToken();
                }}
              >
                Lưu token
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !(status?.hasToken ?? false)}
                onClick={() => {
                  void handleTestConnection();
                }}
              >
                Kiểm tra kết nối
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !(status?.hasToken ?? false)}
                onClick={() => {
                  void handleRemoveToken();
                }}
              >
                Xóa token
              </button>
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Thêm Group / Channel được phép</span>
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
              placeholder={targetType === 'thread' ? 'Discussion ID (-1001234567890_123)' : targetMethod === 'public-preview' ? '@channelusername' : 'Chat ID (-1001234567890)'}
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
            />
            <div className="filter-grid">
              <select
                className="select"
                value={targetType}
                onChange={(event) =>
                  setTargetType(
                    event.target.value === 'thread' ? 'thread' : event.target.value === 'group' ? 'group' : 'channel',
                  )
                }
              >
                <option value="channel">Channel</option>
                <option value="group">Group</option>
                <option value="thread">Luồng bình luận (Discussion)</option>
              </select>
              <select
                className="select"
                value={targetType === 'thread' ? 'dom' : targetMethod}
                disabled={targetType === 'thread'}
                onChange={(event) =>
                  setTargetMethod(
                    event.target.value === 'official-api'
                      ? 'official-api'
                      : event.target.value === 'public-preview' ? 'public-preview' : 'dom',
                  )
                }
              >
                <option value="dom">Web DOM</option>
                <option value="official-api">Bot API</option>
                <option value="public-preview">Public Preview (kênh công khai, xác minh qua Bot)</option>
              </select>
            </div>
            {targetType === 'thread' && (
              <div className="field-group">
                <span className="row-sub">Chỉ thu thập luồng này. Xác nhận ID kênh đã cấp quyền và ID bài viết gốc, không dùng ID bài chuyển tiếp trong nhóm.</span>
                <select className="select" aria-label="Kênh gốc" value={parentContainerId} onChange={(event) => setParentContainerId(event.target.value)}>
                  <option value="">Chọn kênh gốc đã cấp quyền</option>
                  {(status?.targets ?? []).filter((target) => target.containerType === 'channel' && target.enabled && target.scopeVerified && target.permissionStatus === 'authorized' && target.preferredMethod === 'dom').map((target) => (
                    <option key={target.containerId} value={target.containerId}>{target.displayName}</option>
                  ))}
                </select>
                <input className="input" placeholder="ID bài đăng gốc" value={parentExternalId} onChange={(event) => setParentExternalId(event.target.value)} />
              </div>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                busy ||
                targetId.trim().length === 0 ||
                targetName.trim().length === 0 ||
                (targetType === 'thread' && (!parentContainerId || !/^[1-9]\d*$/.test(parentExternalId.trim())))
              }
              onClick={() => {
                void handleAddTarget();
              }}
            >
              Thêm target
            </button>
          </div>

          <p className="row-sub">Bật tự động bình luận riêng cho từng kênh Web DOM. Chỉ thu luồng thuộc bài đăng của kênh, không thu toàn bộ nhóm Discussion. Tab Telegram có thể tự chuyển vào luồng rồi trở về kênh; thao tác thủ công sẽ dừng lượt quét.</p>
          {(status?.targets ?? []).length > 0 && (
            <div className="row-list">
              {(status?.targets ?? []).map((target) => (
                <div key={target.containerId} className="list-row">
                  <div className="row-text">
                    <span className="row-title">
                      {target.displayName} ({target.containerType})
                    </span>
                    <span className="row-sub">
                      {status?.publicChannelUsernames[target.containerId] ? '@' + status.publicChannelUsernames[target.containerId] + ' · ' : ''}{target.containerId} · {target.preferredMethod} ·{' '}
                      {target.permissionStatus}
                    </span>
                  </div>
                  {target.containerType==='channel' && target.preferredMethod==='dom' && target.enabled && target.scopeVerified && target.permissionStatus==='authorized' && (
                    <button type="button" className="btn btn-secondary" disabled={busy} aria-pressed={status?.autoCommentChannels?.includes(target.containerId)??false} onClick={()=>{void handleAutoComments(target.containerId,!status?.autoCommentChannels?.includes(target.containerId));}}>
                      {status?.autoCommentChannels?.includes(target.containerId)?'Tắt tự động bình luận':'Bật tự động bình luận'}
                    </button>
                  )}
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
        </>
      )}
    </section>
  );
};
