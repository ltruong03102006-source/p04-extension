import type { SocialRecord, SocialSourceId } from '@/core/contracts';
import { matchesFacebookPermalinkScope, resolveFacebookScope } from '@/collectors/adapters/facebook';
import type { MessageSenderInfo } from '../messaging';

interface SocialDomScopePayload {
  readonly source: SocialSourceId;
  readonly containerId: string;
  readonly pageUrl: string;
  readonly events: readonly Pick<SocialRecord, 'source' | 'containerId' | 'collectionMethod' | 'sourceUrl'>[];
}

interface VerifiedDomScope {
  readonly containerId: string;
  readonly containerType: 'page' | 'group' | null;
}

const parseUrl = (value: string | undefined): URL | null => {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const resolvePageScope = (source: SocialSourceId, url: URL): VerifiedDomScope | null => {
  if (source === 'telegram' && url.origin === 'https://web.telegram.org') {
    const containerId = url.hash.replace(/^#/, '').split(/[?_]/, 1)[0];
    return containerId && /^-\d+$/.test(containerId) ? { containerId, containerType: null } : null;
  }
  if (source === 'facebook' && url.origin === 'https://www.facebook.com') {
    const scope = resolveFacebookScope(url.href);
    return scope.status === 'verified' ? { containerId: scope.containerId, containerType: scope.containerType } : null;
  }
  return null;
};

const matchesTelegramRecordScope = (value: string, containerId: string): boolean => {
  const url = parseUrl(value);
  return url !== null && url.username === '' && url.password === '' &&
    resolvePageScope('telegram', url)?.containerId === containerId;
};

export const verifySocialDomScope = (
  payload: SocialDomScopePayload,
  sender: MessageSenderInfo,
  extensionId: string,
): VerifiedDomScope | null => {
  if (sender.id !== extensionId || !sender.tab) return null;
  const senderUrl = parseUrl(sender.url);
  const pageUrl = parseUrl(payload.pageUrl);
  if (!senderUrl || !pageUrl) return null;
  const actualScope = resolvePageScope(payload.source, senderUrl);
  const claimedScope = resolvePageScope(payload.source, pageUrl);
  if (
    !actualScope ||
    !claimedScope ||
    actualScope.containerId !== payload.containerId ||
    claimedScope.containerId !== payload.containerId ||
    actualScope.containerType !== claimedScope.containerType ||
    payload.events.length === 0 ||
    payload.events.some((event) =>
      event.source !== payload.source ||
      event.containerId !== payload.containerId ||
      event.collectionMethod !== 'dom' ||
      (payload.source === 'telegram' && (
        event.sourceUrl === null || !matchesTelegramRecordScope(event.sourceUrl, actualScope.containerId)
      )) ||
      (payload.source === 'facebook' && (
        actualScope.containerType === null ||
        event.sourceUrl === null ||
        !matchesFacebookPermalinkScope(event.sourceUrl, actualScope.containerId, actualScope.containerType)
      )),
    )
  ) {
    return null;
  }
  return actualScope;
};
