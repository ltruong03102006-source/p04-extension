import { useState } from 'react';
import type { StructuredError } from '@/core/errors';
import {
  getTelegramStatus,
  removeTelegramTarget,
  removeTelegramToken,
  runTelegramNow,
  saveTelegramToken,
  setTelegramEnabled,
  setTelegramMethod,
  testTelegramConnection,
  upsertTelegramTarget,
} from '@/infrastructure/browser/telegram-client';
import type {
  TelegramMethodPreference,
  TelegramStatusData,
} from '@/infrastructure/messaging';
import { formatDateTime } from '../models/ui-models';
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

export const TelegramSourcePanel = () => {
  const [status, setStatus] = useState<TelegramStatusData | null>(null);
  const [panelTab, setPanelTab] = useState<'overview' | 'config'>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);

  const [targetName, setTargetName] = useState('');
  const [targetId, setTargetId] = useState('');
  const [targetType, setTargetType] = useState<'channel' | 'group'>('channel');
  const [targetMethod, setTargetMethod] = useState<'official-api' | 'dom'>(
    'dom',
  );

  const refreshStatus = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await getTelegramStatus();
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
  };

  const handleToggleEnabled = async (): Promise<void> => {
    const next = !(status?.enabled ?? false);
    setBusy(true);
    setError(null);
    setInfoText(null);
    const res = await setTelegramEnabled(next);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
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
    setStatus(res.data);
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
    setStatus(res.data);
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
    setStatus(res.data);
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
      `Đã lấy ${res.data.fetchedUpdates} updates · Thêm mới: ${res.data.insertedCount} · Cập nhật: ${res.data.updatedCount}.`,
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
      enabled: false,
      preferredMethod: targetMethod,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatus(res.data);
    setTargetId('');
    setTargetName('');
    setInfoText(
      'Đã thêm target ở trạng thái tạm tắt cho tới khi xác minh quyền truy cập.',
    );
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
    setStatus(res.data);
  };

  const enabled = status?.enabled ?? false;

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
                ? `${status.recordCount} bản ghi · ${status.targets.length} target`
                : 'Bấm Làm mới để tải trạng thái thực tế'}
            </span>
          </div>
        </div>
        <StatusPill status={enabled ? 'ready' : 'disabled'} />
      </div>

      <div className="action-row">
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
                {status ? `${status.postCount} / ${status.messageCount}` : '0 / 0'}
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
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                void handleToggleEnabled();
              }}
            >
              {enabled ? 'Tạm tắt' : 'Bật'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !(status?.hasToken ?? false)}
              onClick={() => {
                void handleRunNow();
              }}
            >
              Thu thập API ngay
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
                  value === 'dom'
                ) {
                  void handleMethodChange(value);
                }
              }}
            >
              <option value="hybrid">Hybrid (ưu tiên Official API)</option>
              <option value="official-api">Official Bot API</option>
              <option value="dom">Telegram Web A (DOM)</option>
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
              placeholder="Chat ID (ví dụ: -1001234567890)"
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
            />
            <div className="filter-grid">
              <select
                className="select"
                value={targetType}
                onChange={(event) =>
                  setTargetType(
                    event.target.value === 'group' ? 'group' : 'channel',
                  )
                }
              >
                <option value="channel">Channel</option>
                <option value="group">Group</option>
              </select>
              <select
                className="select"
                value={targetMethod}
                onChange={(event) =>
                  setTargetMethod(
                    event.target.value === 'official-api'
                      ? 'official-api'
                      : 'dom',
                  )
                }
              >
                <option value="dom">Web DOM</option>
                <option value="official-api">Bot API</option>
              </select>
            </div>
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
                      {target.containerId} · {target.preferredMethod} ·{' '}
                      {target.permissionStatus}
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
        </>
      )}
    </section>
  );
};
