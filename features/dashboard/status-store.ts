import { useSyncExternalStore } from 'react';
import type { StructuredError } from '@/core/errors';
import type { SourceDescriptor } from '@/collectors/contracts';
import type {
  StorageStatisticsData,
  StorageStatusData,
  SystemStatusData,
} from '@/infrastructure/messaging';
import {
  getStorageStatistics,
  getStorageStatus,
  getSystemStatus,
  listSources,
} from '@/infrastructure/browser/runtime-client';

export interface ExtensionSnapshot {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly systemStatus: SystemStatusData | null;
  readonly sources: readonly SourceDescriptor[];
  readonly storageStatus: StorageStatusData | null;
  readonly storageStats: StorageStatisticsData | null;
  readonly error: StructuredError | null;
}

const initialSnapshot: ExtensionSnapshot = {
  phase: 'idle',
  systemStatus: null,
  sources: [],
  storageStatus: null,
  storageStats: null,
  error: null,
};

let snapshot: ExtensionSnapshot = initialSnapshot;
let inFlight = false;
const listeners = new Set<() => void>();

const emit = (next: ExtensionSnapshot): void => {
  snapshot = next;
  listeners.forEach((listener) => listener());
};

export const refreshExtensionState = async (): Promise<void> => {
  if (inFlight) {
    return;
  }
  inFlight = true;
  emit({
    ...snapshot,
    phase: 'loading',
    error: null,
  });

  const [statusResponse, sourcesResponse, storageStatusResponse] =
    await Promise.all([getSystemStatus(), listSources(), getStorageStatus()]);

  const statsResponse =
    storageStatusResponse.ok && storageStatusResponse.data.ready
      ? await getStorageStatistics()
      : null;

  inFlight = false;

  if (!statusResponse.ok) {
    emit({
      ...snapshot,
      phase: 'error',
      error: statusResponse.error,
    });
    return;
  }

  if (!sourcesResponse.ok) {
    emit({
      ...snapshot,
      phase: 'error',
      systemStatus: statusResponse.data,
      error: sourcesResponse.error,
    });
    return;
  }

  const storageStatus = storageStatusResponse.ok
    ? storageStatusResponse.data
    : null;
  const storageStats =
    statsResponse !== null && statsResponse.ok ? statsResponse.data : null;

  emit({
    phase: 'ready',
    systemStatus: statusResponse.data,
    sources: sourcesResponse.data.sources,
    storageStatus,
    storageStats,
    error:
      storageStatusResponse.ok
        ? statsResponse !== null && !statsResponse.ok
          ? statsResponse.error
          : null
        : storageStatusResponse.error,
  });
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (snapshot.phase === 'idle' && !inFlight) {
    void refreshExtensionState();
  }
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = (): ExtensionSnapshot => snapshot;

export const useExtensionSnapshot = (): ExtensionSnapshot =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
