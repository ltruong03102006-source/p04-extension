import { useSyncExternalStore } from 'react';
import type { StructuredError } from '@/core/errors';
import type { AuthorizedSocialTarget, SocialSourceId } from '@/core/contracts';
import { getFacebookStatus } from '@/infrastructure/browser/facebook-client';
import { getTelegramStatus } from '@/infrastructure/browser/telegram-client';
import { getZaloStatus } from '@/infrastructure/browser/zalo-client';
import type { SourceDescriptor } from '@/collectors/contracts';
import type {
  CollectionEngineStatusData,
  CollectionRunItem,
  DeliveryOverviewData,
  FireAntAuthStatusData,
  StorageStatisticsData,
  StorageStatusData,
  SystemStatusData,
} from '@/infrastructure/messaging';
import {
  getCollectionStatus,
  getDeliveryOverview,
  getFireAntAuthStatus,
  getStorageStatistics,
  getStorageStatus,
  getSystemStatus,
  listCollectionRuns,
  listSources,
} from '@/infrastructure/browser/runtime-client';

export interface SocialOverviewSource {
  readonly sourceId:SocialSourceId;
  readonly enabled:boolean;
  readonly status:string;
  readonly lastSuccessfulRunAt:string|null;
}

const hasAuthorizedTarget=(targets:readonly AuthorizedSocialTarget[])=>targets.some((target)=>target.enabled&&target.scopeVerified&&target.permissionStatus==='authorized');

export interface ExtensionSnapshot {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly systemStatus: SystemStatusData | null;
  readonly sources: readonly SourceDescriptor[];
  readonly storageStatus: StorageStatusData | null;
  readonly storageStats: StorageStatisticsData | null;
  readonly engineStatus: CollectionEngineStatusData | null;
  readonly recentRuns: readonly CollectionRunItem[];
  readonly deliveryOverview: DeliveryOverviewData | null;
  readonly fireAntAuth: FireAntAuthStatusData | null;
  readonly error: StructuredError | null;
  readonly socialSources?:readonly SocialOverviewSource[];
}

const initialSnapshot: ExtensionSnapshot = {
  phase: 'idle',
  systemStatus: null,
  sources: [],
  storageStatus: null,
  storageStats: null,
  engineStatus: null,
  recentRuns: [],
  deliveryOverview: null,
  fireAntAuth: null,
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

  const [
    statusResponse,
    sourcesResponse,
    storageStatusResponse,
    fireAntAuthResponse,
  ] = await Promise.all([
    getSystemStatus(),
    listSources(),
    getStorageStatus(),
    getFireAntAuthStatus(),
  ]);

  const storageReady =
    storageStatusResponse.ok && storageStatusResponse.data.ready;

  const [
    statsResponse,
    engineStatusResponse,
    runsResponse,
    deliveryResponse,
    facebookResponse,
    telegramResponse,
    zaloResponse,
  ] = storageReady
    ? await Promise.all([
        getStorageStatistics(),
        getCollectionStatus(),
        listCollectionRuns(10),
        getDeliveryOverview(),
        getFacebookStatus(),
        getTelegramStatus(),
        getZaloStatus(),
      ])
    : [null, null, null, null, null, null, null];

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
  const engineStatus =
    engineStatusResponse !== null && engineStatusResponse.ok
      ? engineStatusResponse.data
      : null;
  const recentRuns =
    runsResponse !== null && runsResponse.ok ? runsResponse.data.runs : [];
  const deliveryOverview =
    deliveryResponse !== null && deliveryResponse.ok
      ? deliveryResponse.data
      : null;
  const fireAntAuth = fireAntAuthResponse.ok
    ? fireAntAuthResponse.data
    : null;

  const socialSources:SocialOverviewSource[]=[];
  if(facebookResponse?.ok){const s=facebookResponse.data;socialSources.push({sourceId:'facebook',enabled:s.enabled,status:!s.enabled?'disabled':hasAuthorizedTarget(s.targets)?'waiting':'permission_required',lastSuccessfulRunAt:s.lastSuccessfulAt});}
  if(telegramResponse?.ok){const s=telegramResponse.data;const active=s.targets.filter((t)=>(s.methodPreference==='hybrid'||t.preferredMethod===s.methodPreference)&&(t.preferredMethod==='dom'||s.hasToken));socialSources.push({sourceId:'telegram',enabled:s.enabled,status:!s.enabled?'disabled':hasAuthorizedTarget(active)?'waiting':'permission_required',lastSuccessfulRunAt:s.lastSuccessfulAt});}
  if(zaloResponse?.ok){const s=zaloResponse.data;socialSources.push({sourceId:'zalo',enabled:s.enabled,status:s.enabled?'permission_required':'disabled',lastSuccessfulRunAt:null});}

  emit({
    socialSources,
    phase: 'ready',
    systemStatus: statusResponse.data,
    sources: sourcesResponse.data.sources,
    storageStatus,
    storageStats,
    engineStatus,
    recentRuns,
    deliveryOverview,
    fireAntAuth,
    error: storageStatusResponse.ok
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
