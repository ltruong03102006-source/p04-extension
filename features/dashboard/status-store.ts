import { useSyncExternalStore } from 'react';
import type { StructuredError } from '@/core/errors';
import type { SourceDescriptor } from '@/collectors/contracts';
import type { SystemStatusData } from '@/infrastructure/messaging';
import {
  getSystemStatus,
  listSources,
} from '@/infrastructure/browser/runtime-client';

export interface ExtensionSnapshot {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly systemStatus: SystemStatusData | null;
  readonly sources: readonly SourceDescriptor[];
  readonly error: StructuredError | null;
}

const initialSnapshot: ExtensionSnapshot = {
  phase: 'idle',
  systemStatus: null,
  sources: [],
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

  const [statusResponse, sourcesResponse] = await Promise.all([
    getSystemStatus(),
    listSources(),
  ]);

  inFlight = false;

  if (!statusResponse.ok) {
    emit({
      phase: 'error',
      systemStatus: snapshot.systemStatus,
      sources: snapshot.sources,
      error: statusResponse.error,
    });
    return;
  }

  if (!sourcesResponse.ok) {
    emit({
      phase: 'error',
      systemStatus: statusResponse.data,
      sources: snapshot.sources,
      error: sourcesResponse.error,
    });
    return;
  }

  emit({
    phase: 'ready',
    systemStatus: statusResponse.data,
    sources: sourcesResponse.data.sources,
    error: null,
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
