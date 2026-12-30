import type { SocialRecord, SocialSourceId } from '@/core/contracts';
import type { MessageSenderInfo } from '../messaging';

interface SocialDomScopePayload {
  readonly source: SocialSourceId;
  readonly containerId: string;
  readonly pageUrl: string;
  readonly events: readonly Pick<SocialRecord, 'source' | 'containerId' | 'collectionMethod'>[];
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
    const parts = url.pathname.split('/').filter(Boolean);
    const containerType = parts[0] === 'groups' ? 'group' : 'page';
    const containerId = containerType === 'group' ? parts[1] : parts[0];
    if (!containerId || ['home.php', 'watch', 'marketplace', 'notifications', 'messages', 'profile.php'].includes(containerId)) return null;
    return { containerId, containerType };
  }
  return null;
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
      event.collectionMethod !== 'dom',
    )
  ) {
    return null;
  }
  return actualScope;
};
