import { useState } from 'react';
import type { FinancialRecord } from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import { SourceList } from '@/features/dashboard/components/source-list';
import { StatusBadge } from '@/features/dashboard/components/status-badge';
import {
  refreshExtensionState,
  useExtensionSnapshot,
} from '@/features/dashboard/status-store';
import {
  backfillOutboxEvents,
  connectFireAntAuth,
  disconnectFireAntAuth,
  exportNow,
  listPersistedRecords,
  listRecordVersions,
  pauseCollection,
  resumeCollection,
  retryFailedDeliveries,
  runCollectionNow,
  runMockCollection,
  startCollection,
  stopCollection,
  updateSourceEnabled,
} from '@/infrastructure/browser/runtime-client';
import type {
  MockCollectionData,
  MockScenarioParam,
  RecordVersionItem,
} from '@/infrastructure/messaging';
import {
  APP_COLLECTION_MODE,
  APP_ENVIRONMENT,
  APP_NAME,
  APP_VERSION,
} from '@/shared/constants/app';

const SCENARIO_OPTIONS: readonly {
  readonly value: MockScenarioParam;
  readonly label: string;
}[] = [
  { value: 'initial', label: 'Initial (A, B, C)' },
  { value: 'duplicate', label: 'Duplicate (A, B, C)' },
  { value: 'additional', label: 'Additional (A, B, C, D)' },
  { value: 'updated', label: 'Updated (A revised + B, C, D)' },
];

const formatBytes = (bytes: number | null): string => {
  if (bytes === null) {
    return 'N/A';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const App = () => {
  const snapshot = useExtensionSnapshot();
  const [scenario, setScenario] = useState<MockScenarioParam>('initial');
  const [isCollecting, setIsCollecting] = useState(false);
  const [exportFormat, setExportFormat] = useState<'json' | 'jsonl'>('json');
  const [exportMode, setExportMode] = useState<
    'incremental' | 'snapshot' | 'replay'
  >('incremental');
  const [exportSourceFilter, setExportSourceFilter] = useState('');
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [fireAntToken, setFireAntToken] = useState('');
  const [fireAntScheme, setFireAntScheme] = useState<'Bearer' | 'Custom'>(
    'Bearer',
  );
  const [mockResult, setMockResult] = useState<MockCollectionData | null>(null);
  const [persistedRecords, setPersistedRecords] = useState<
    readonly FinancialRecord[]
  >([]);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [versionHistory, setVersionHistory] = useState<
    readonly RecordVersionItem[]
  >([]);
  const [collectionError, setCollectionError] =
    useState<StructuredError | null>(null);

  const loadPersistedRecords = async (): Promise<void> => {
    const response = await listPersistedRecords({ offset: 0, limit: 20 });
    if (response.ok) {
      setPersistedRecords(response.data.items);
    } else {
      setCollectionError(response.error);
    }
  };

  const handleRunScenario = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);

    const response = await runMockCollection({
      scenario,
      persist: true,
    });
    setIsCollecting(false);

    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }

    setMockResult(response.data);
    await Promise.all([refreshExtensionState(), loadPersistedRecords()]);
  };

  const handleLoadVersions = async (recordId: string): Promise<void> => {
    setSelectedRecordId(recordId);
    setCollectionError(null);
    const response = await listRecordVersions(recordId);
    if (!response.ok) {
      setCollectionError(response.error);
      setVersionHistory([]);
      return;
    }
    setVersionHistory(response.data.versions);
  };

  const handleEngineAction = async (
    action: () => ReturnType<typeof startCollection>,
  ): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    const response = await action();
    setIsCollecting(false);
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    await Promise.all([refreshExtensionState(), loadPersistedRecords()]);
  };

  const handleExportNow = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    setExportMessage(null);
    const trimmedSource = exportSourceFilter.trim();
    const response = await exportNow({
      format: exportFormat,
      mode: exportMode,
      ...(trimmedSource.length > 0 ? { sourceId: trimmedSource } : {}),
    });
    setIsCollecting(false);
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    setExportMessage(
      response.data.exportedCount > 0
        ? `Exported ${response.data.exportedCount} item(s) (${exportMode} / ${exportFormat}).`
        : 'No eligible items to export.',
    );
    await refreshExtensionState();
  };

  const handleRetryFailed = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    setExportMessage(null);
    const response = await retryFailedDeliveries(exportFormat);
    setIsCollecting(false);
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    setExportMessage(
      `Retry processed ${response.data.exportedCount} failed event(s).`,
    );
    await refreshExtensionState();
  };

  const handleBackfill = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    setExportMessage(null);
    const response = await backfillOutboxEvents();
    setIsCollecting(false);
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    setExportMessage(
      `Backfill scanned ${response.data.scanned}, created ${response.data.created}, skipped ${response.data.skipped}.`,
    );
    await refreshExtensionState();
  };

  const handleFireAntConnect = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    const response = await connectFireAntAuth({
      token: fireAntToken,
      scheme: fireAntScheme,
    });
    setIsCollecting(false);
    setFireAntToken('');
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    if (response.data.lastError) {
      setCollectionError(response.data.lastError);
    }
    await refreshExtensionState();
  };

  const handleFireAntDisconnect = async (): Promise<void> => {
    setIsCollecting(true);
    setCollectionError(null);
    const response = await disconnectFireAntAuth();
    setIsCollecting(false);
    if (!response.ok) {
      setCollectionError(response.error);
      return;
    }
    await refreshExtensionState();
  };

  const storageError = snapshot.storageStatus?.error ?? null;
  const estimateText = snapshot.storageStats?.estimate.supported
    ? `${formatBytes(snapshot.storageStats.estimate.usageBytes)} / ${formatBytes(snapshot.storageStats.estimate.quotaBytes)}`
    : 'Unavailable';

  return (
    <main className="panel-shell">
      <header className="panel-header">
        <div>
          <h1 className="panel-title">
            {snapshot.systemStatus?.name ?? APP_NAME}
          </h1>
          <p className="panel-subtitle">
            Phase 5 Outbox &amp; Delivery &middot; v
            {snapshot.systemStatus?.version ?? APP_VERSION}
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            void refreshExtensionState();
            void loadPersistedRecords();
          }}
          disabled={snapshot.phase === 'loading'}
        >
          Refresh
        </button>
      </header>

      <section className="section" aria-labelledby="system-heading">
        <h2 id="system-heading" className="section-title">
          System Overview
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>System Status</dt>
            <dd>
              {snapshot.systemStatus ? (
                <StatusBadge status={snapshot.systemStatus.status} />
              ) : (
                <span className="muted-text">
                  {snapshot.phase === 'error' ? 'error' : 'loading...'}
                </span>
              )}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Environment</dt>
            <dd className="mono-text">
              {snapshot.systemStatus?.environment ?? APP_ENVIRONMENT}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Collection Mode</dt>
            <dd className="mono-text">
              {snapshot.systemStatus?.collectionMode ?? APP_COLLECTION_MODE}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Registered Sources</dt>
            <dd>{snapshot.systemStatus?.registeredSourceCount ?? 0}</dd>
          </div>
        </dl>

        {snapshot.error && (
          <div className="error-box" role="alert">
            <strong>
              {snapshot.error.code} ({snapshot.error.category})
            </strong>
            <p>{snapshot.error.message}</p>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="engine-heading">
        <h2 id="engine-heading" className="section-title">
          Collector Engine
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>Desired State</dt>
            <dd className="mono-text">
              {snapshot.engineStatus?.desiredState ?? 'stopped'}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Active Jobs</dt>
            <dd>{snapshot.engineStatus?.activeJobCount ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Next Scheduled</dt>
            <dd className="mono-text">
              {snapshot.engineStatus?.nextScheduledAt ?? 'None'}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Last Successful</dt>
            <dd className="mono-text">
              {snapshot.engineStatus?.sources[0]?.lastSuccessfulRunAt ?? 'None'}
            </dd>
          </div>
        </dl>

        <div className="scenario-controls">
          <button
            type="button"
            className="primary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleEngineAction(startCollection);
            }}
          >
            Start
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleEngineAction(pauseCollection);
            }}
          >
            Pause
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleEngineAction(resumeCollection);
            }}
          >
            Resume
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleEngineAction(stopCollection);
            }}
          >
            Stop
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleEngineAction(() => runCollectionNow());
            }}
          >
            Run Now
          </button>
        </div>

        {snapshot.engineStatus && snapshot.engineStatus.sources.length > 0 && (
          <ul className="source-list">
            {snapshot.engineStatus.sources.map((src) => (
              <li key={`${src.sourceId}:${src.scopeId}`} className="source-item">
                <div className="source-item-header">
                  <span className="source-name">
                    {src.sourceId} ({src.scopeId})
                  </span>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={isCollecting}
                    onClick={() => {
                      void handleEngineAction(() =>
                        updateSourceEnabled(src.sourceId, !src.enabled),
                      );
                    }}
                  >
                    {src.enabled ? 'Disable' : 'Enable'}
                  </button>
                </div>
                <div className="record-meta">
                  <span>
                    Status: {src.status} &middot; Retries: {src.retryAttempt}
                  </span>
                  {src.cooldownUntil && (
                    <span>Cooldown until: {src.cooldownUntil}</span>
                  )}
                  {src.lastError && (
                    <span>
                      Last error: {src.lastError.code} ({src.lastError.message})
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section" aria-labelledby="runs-heading">
        <h2 id="runs-heading" className="section-title">
          Recent Collection Runs
        </h2>
        {snapshot.recentRuns.length === 0 ? (
          <p className="muted-text">No collection runs recorded yet.</p>
        ) : (
          <ul className="record-list">
            {snapshot.recentRuns.map((run) => (
              <li key={run.runId} className="record-card">
                <div className="record-header">
                  <strong>
                    {run.sourceId} &middot; {run.mode}
                  </strong>
                  <span className="version-pill">{run.status}</span>
                </div>
                <div className="record-meta">
                  <span>
                    Trigger: {run.trigger} &middot; Attempt: {run.attempt}
                  </span>
                  <span>
                    Inserted: {run.metrics.insertedCount} &middot; Updated:{' '}
                    {run.metrics.updatedCount} &middot; Unchanged:{' '}
                    {run.metrics.unchangedCount} &middot; Skipped:{' '}
                    {run.metrics.prefetchSkippedCount} &middot; Invalid:{' '}
                    {run.metrics.invalidCount} &middot; Failed:{' '}
                    {run.metrics.failedCount}
                  </span>
                  <span>
                    Requests: {run.metrics.requestCount} &middot; Duration:{' '}
                    {run.metrics.durationMs}ms &middot; Checkpoint:{' '}
                    {run.metrics.checkpointCommitted ? 'committed' : 'none'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section" aria-labelledby="export-heading">
        <h2 id="export-heading" className="section-title">
          Export Manager
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>Total Records</dt>
            <dd>{snapshot.deliveryOverview?.totalRecords ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Total Events</dt>
            <dd>{snapshot.deliveryOverview?.totalEvents ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Pending / Processing</dt>
            <dd>
              {snapshot.deliveryOverview?.pendingCount ?? 0} /{' '}
              {snapshot.deliveryOverview?.processingCount ?? 0}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Delivered / Failed</dt>
            <dd>
              {snapshot.deliveryOverview?.deliveredCount ?? 0} /{' '}
              {snapshot.deliveryOverview?.failedCount ?? 0}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Last Export</dt>
            <dd className="mono-text">
              {snapshot.deliveryOverview?.lastExportAt ?? 'None'}
            </dd>
          </div>
        </dl>

        <div className="scenario-controls">
          <select
            aria-label="Export format"
            className="scenario-select"
            value={exportFormat}
            onChange={(event) => {
              setExportFormat(
                event.target.value === 'jsonl' ? 'jsonl' : 'json',
              );
            }}
          >
            <option value="json">JSON</option>
            <option value="jsonl">JSONL</option>
          </select>
          <select
            aria-label="Export mode"
            className="scenario-select"
            value={exportMode}
            onChange={(event) => {
              const value = event.target.value;
              setExportMode(
                value === 'snapshot' || value === 'replay'
                  ? value
                  : 'incremental',
              );
            }}
          >
            <option value="incremental">Incremental</option>
            <option value="snapshot">Full Snapshot</option>
            <option value="replay">Replay Events</option>
          </select>
          <input
            type="text"
            aria-label="Source filter"
            className="scenario-select"
            placeholder="Source filter (optional)"
            value={exportSourceFilter}
            onChange={(event) => {
              setExportSourceFilter(event.target.value);
            }}
          />
        </div>

        <div className="scenario-controls">
          <button
            type="button"
            className="primary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleExportNow();
            }}
          >
            Export Now
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleRetryFailed();
            }}
          >
            Retry Failed
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleBackfill();
            }}
          >
            Backfill Events
          </button>
        </div>

        {exportMessage && <p className="mock-notice">{exportMessage}</p>}

        {snapshot.deliveryOverview &&
          snapshot.deliveryOverview.recentBatches.length > 0 && (
            <ul className="record-list">
              {snapshot.deliveryOverview.recentBatches.map((batch) => (
                <li key={batch.batchId} className="record-card">
                  <div className="record-header">
                    <strong>
                      {batch.mode} &middot; {batch.format.toUpperCase()}
                    </strong>
                    <span className="version-pill">{batch.status}</span>
                  </div>
                  <div className="record-meta">
                    <span>
                      Batch: {batch.batchId} &middot; Count: {batch.recordCount}
                    </span>
                    <span>
                      Download ID: {batch.downloadId ?? 'null'} &middot;{' '}
                      {batch.createdAt}
                    </span>
                    {batch.filename && <span>File: {batch.filename}</span>}
                    {batch.error && <span>Error: {batch.error.message}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="section" aria-labelledby="storage-heading">
        <h2 id="storage-heading" className="section-title">
          Storage Overview
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>Database Status</dt>
            <dd>
              <span
                className={`status-badge ${snapshot.storageStatus?.ready ? 'status-idle' : 'status-error'}`}
              >
                {snapshot.storageStatus?.ready ? 'ready' : 'unavailable'}
              </span>
            </dd>
          </div>
          <div className="overview-item">
            <dt>Schema Version</dt>
            <dd className="mono-text">
              v{snapshot.storageStatus?.schemaVersion ?? 1}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Total Records</dt>
            <dd>{snapshot.storageStats?.totalRecords ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Total Versions</dt>
            <dd>{snapshot.storageStats?.totalVersions ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Identity Aliases</dt>
            <dd>{snapshot.storageStats?.totalIdentities ?? 0}</dd>
          </div>
          <div className="overview-item">
            <dt>Storage Estimate</dt>
            <dd className="mono-text">{estimateText}</dd>
          </div>
        </dl>
        {storageError && (
          <div className="error-box" role="alert">
            <strong>
              {storageError.code} ({storageError.category})
            </strong>
            <p>{storageError.message}</p>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="fireant-auth-heading">
        <h2 id="fireant-auth-heading" className="section-title">
          FireAnt Authentication
        </h2>
        <dl className="overview-grid">
          <div className="overview-item">
            <dt>Auth Status</dt>
            <dd className="mono-text">
              {snapshot.fireAntAuth?.status ?? 'disconnected'}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Capabilities</dt>
            <dd className="mono-text">
              {(snapshot.fireAntAuth?.availableCapabilities ?? ['news']).join(
                ', ',
              )}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Scheme</dt>
            <dd className="mono-text">
              {snapshot.fireAntAuth?.scheme ?? 'None'}
            </dd>
          </div>
          <div className="overview-item">
            <dt>Expires At</dt>
            <dd className="mono-text">
              {snapshot.fireAntAuth?.expiresAt ?? 'Unknown'}
            </dd>
          </div>
        </dl>

        <div className="scenario-controls">
          <select
            aria-label="FireAnt auth scheme"
            className="scenario-select"
            value={fireAntScheme}
            onChange={(event) => {
              setFireAntScheme(
                event.target.value === 'Custom' ? 'Custom' : 'Bearer',
              );
            }}
          >
            <option value="Bearer">Bearer</option>
            <option value="Custom">Custom Header</option>
          </select>
          <input
            type="password"
            aria-label="FireAnt access token"
            className="scenario-select"
            placeholder="Authorized API token"
            value={fireAntToken}
            autoComplete="off"
            onChange={(event) => {
              setFireAntToken(event.target.value);
            }}
          />
        </div>

        <div className="scenario-controls">
          <button
            type="button"
            className="primary-button"
            disabled={isCollecting || fireAntToken.trim().length === 0}
            onClick={() => {
              void handleFireAntConnect();
            }}
          >
            Verify &amp; Connect
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isCollecting}
            onClick={() => {
              void handleFireAntDisconnect();
            }}
          >
            Disconnect
          </button>
        </div>

        {snapshot.fireAntAuth?.lastError && (
          <div className="error-box" role="alert">
            <strong>{snapshot.fireAntAuth.lastError.code}</strong>
            <p>{snapshot.fireAntAuth.lastError.message}</p>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="sources-heading">
        <h2 id="sources-heading" className="section-title">
          Registered Sources
        </h2>
        <SourceList sources={snapshot.sources} />
      </section>

      <section className="section" aria-labelledby="mock-heading">
        <h2 id="mock-heading" className="section-title">
          Mock Collection &amp; Persistence
        </h2>
        <div className="scenario-controls">
          <label htmlFor="scenario-select" className="sr-only">
            Mock scenario
          </label>
          <select
            id="scenario-select"
            className="scenario-select"
            value={scenario}
            onChange={(event) => {
              const value = event.target.value;
              const match = SCENARIO_OPTIONS.find(
                (option) => option.value === value,
              );
              if (match) {
                setScenario(match.value);
              }
            }}
          >
            {SCENARIO_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              void handleRunScenario();
            }}
            disabled={isCollecting}
          >
            {isCollecting ? 'Running...' : 'Run & Persist'}
          </button>
        </div>

        <p className="mock-notice">
          Deterministic fixture data only (<code>example.com</code>). Records
          are persisted locally in IndexedDB; no data leaves this extension.
        </p>

        {collectionError && (
          <div className="error-box" role="alert">
            <strong>
              {collectionError.code} ({collectionError.category})
            </strong>
            <p>{collectionError.message}</p>
          </div>
        )}

        {mockResult?.persistence && (
          <dl className="metrics-grid">
            <div className="metric-cell">
              <dt>Received</dt>
              <dd>{mockResult.persistence.total}</dd>
            </div>
            <div className="metric-cell">
              <dt>Inserted</dt>
              <dd>{mockResult.persistence.inserted}</dd>
            </div>
            <div className="metric-cell">
              <dt>Unchanged</dt>
              <dd>{mockResult.persistence.unchanged}</dd>
            </div>
            <div className="metric-cell">
              <dt>Updated</dt>
              <dd>{mockResult.persistence.updated}</dd>
            </div>
            <div className="metric-cell">
              <dt>Failed</dt>
              <dd>{mockResult.persistence.failed}</dd>
            </div>
          </dl>
        )}
      </section>

      <section className="section" aria-labelledby="records-heading">
        <div className="section-header">
          <h2 id="records-heading" className="section-title">
            Persisted Records
          </h2>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              void loadPersistedRecords();
            }}
          >
            Load Records
          </button>
        </div>

        {persistedRecords.length === 0 ? (
          <p className="muted-text">
            No persisted records loaded. Run a mock scenario or click Load
            Records.
          </p>
        ) : (
          <ul className="record-list">
            {persistedRecords.map((record) => (
              <li key={record.id} className="record-card">
                <div className="record-header">
                  <strong>{record.title ?? record.externalId ?? record.type}</strong>
                  <span className="version-pill">v{record.version}</span>
                </div>
                <div className="record-meta">
                  <span>ID: {record.id}</span>
                  <span>
                    Source: {record.sourceId} &middot; Type: {record.type}
                  </span>
                  <span>External ID: {record.externalId ?? 'null'}</span>
                  <span>Hash: {record.contentHash}</span>
                  <span>First: {record.firstCollectedAt}</span>
                  <span>Last: {record.lastCollectedAt}</span>
                  <span>URL: {record.canonicalUrl ?? 'null'}</span>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    void handleLoadVersions(record.id);
                  }}
                >
                  View Versions
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selectedRecordId && (
        <section className="section" aria-labelledby="versions-heading">
          <h2 id="versions-heading" className="section-title">
            Version History
          </h2>
          <p className="source-message">Record: {selectedRecordId}</p>
          {versionHistory.length === 0 ? (
            <p className="muted-text">No versions found.</p>
          ) : (
            <ul className="record-list">
              {versionHistory.map((item) => (
                <li key={`${item.recordId}-v${item.version}`} className="record-card">
                  <div className="record-header">
                    <strong>Version {item.version}</strong>
                    <span className="mono-text">{item.recordedAt}</span>
                  </div>
                  <div className="record-meta">
                    <span>Hash: {item.contentHash}</span>
                  </div>
                  <pre className="json-preview">
                    {JSON.stringify(item.snapshot, null, 2)}
                  </pre>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
};
