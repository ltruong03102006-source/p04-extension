import type {
  FacebookStatusData,
  TelegramStatusData,
  ZaloStatusData,
} from '@/infrastructure/messaging';
import type { DesiredCollectionState } from '@/collectors/policies';
import type { AuthorizedSocialTarget } from '@/core/contracts';

const enabledTargets = (targets: readonly AuthorizedSocialTarget[]) =>
  targets.filter((target) => target.enabled);

const targetReadiness = (targets: readonly AuthorizedSocialTarget[]): string => {
  const configured = enabledTargets(targets);
  if (configured.length === 0) return 'not_configured';
  if (configured.some((target) => target.permissionStatus === 'access_restricted')) {
    return 'permission_required';
  }
  if (configured.some((target) => !target.scopeVerified)) return 'verification_pending';
  if (configured.some((target) => target.permissionStatus !== 'authorized')) {
    return 'permission_required';
  }
  return 'ready';
};

const sourceState = (
  enabled: boolean,
  desiredState: DesiredCollectionState | null,
  lastError: { readonly code: string } | null,
  targets: readonly AuthorizedSocialTarget[],
): string => {
  if (!enabled) return 'disabled';
  if (desiredState !== null && desiredState !== 'running') return 'paused';
  if (lastError) return 'error';
  return targetReadiness(targets);
};

export const getFacebookSourceStatus = (
  status: FacebookStatusData,
  desiredState: DesiredCollectionState | null,
): string => {
  const current = sourceState(status.enabled, desiredState, status.lastError, status.targets);
  return current === 'ready' ? 'dom_configured' : current;
};

export const getTelegramSourceStatus = (
  status: TelegramStatusData,
  desiredState: DesiredCollectionState | null,
): string => {
  if (!status.enabled) return 'disabled';
  if (desiredState !== null && desiredState !== 'running') return 'paused';
  if (status.lastError) return 'error';
  const targets = enabledTargets(status.targets).filter((target) =>
    status.methodPreference === 'hybrid' || target.preferredMethod === status.methodPreference,
  );
  if (targets.length === 0) return 'not_configured';
  const readiness = targetReadiness(targets);
  if (readiness !== 'ready') return readiness;
  const apiTargets = targets.filter((target) => target.preferredMethod !== 'dom');
  if (apiTargets.length > 0 && !status.hasToken) return 'authentication_required';
  if (targets.every((target) => target.preferredMethod === 'dom')) return 'dom_configured';
  if (status.apiConnectionState === 'invalid_token') {
    return 'authentication_required';
  }
  if (status.apiConnectionState === 'access_restricted') return 'permission_required';
  if (status.apiConnectionState === 'rate_limited') return 'rate_limited';
  if (status.apiConnectionState === 'error') return 'error';
  return 'ready';
};

export const getZaloSourceStatus = (
  status: ZaloStatusData,
  desiredState: DesiredCollectionState | null,
): string => {
  const current = sourceState(status.enabled, desiredState, status.lastError, status.targets);
  return current === 'ready' ? 'dom_configured' : current;
};
