import type { FinancialRecord } from './record';

export const TELEGRAM_DOM_PROVENANCE_VERSION = 2;

type TelegramIdentity = Pick<FinancialRecord, 'externalId' | 'metadata'>;

const parseScope = (value: unknown): { peer: string; thread: string | null } | null => {
  if (typeof value !== 'string') return null;
  const match = /^(-[1-9]\d*)(?:_([1-9]\d*))?$/.exec(value);
  return match?.[1] ? { peer: match[1], thread: match[2] ?? null } : null;
};

const isMessageId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d*$/.test(value);

export const matchesTelegramWebMessage = (
  scopeId: unknown, messageId: unknown, sourceUrl: unknown,
): boolean => {
  const scope = parseScope(scopeId);
  if (!scope || !isMessageId(messageId) || typeof sourceUrl !== 'string' || scope.thread === messageId) return false;
  return sourceUrl === 'https://web.telegram.org/a/#' + scopeId + '?msg=' + messageId;
};

export const hasTelegramDomEvidence = (record: TelegramIdentity): boolean => {
  const { externalId, metadata } = record;
  const scope = parseScope(metadata['containerId']);
  return scope !== null && metadata['domBodyVersion'] === TELEGRAM_DOM_PROVENANCE_VERSION &&
    matchesTelegramWebMessage(metadata['containerId'], externalId, metadata['sourceUrl']) &&
    metadata['domListKey'] === scope.peer + '_' + (scope.thread ?? '-1') + '_thread' &&
    metadata['domElementId'] === 'message-' + externalId;
};

const channelLinkId = (peer: string): string | null => {
  const id = Number(peer);
  return Number.isSafeInteger(id) && id <= -1000000000001 && id >= -1997852516352
    ? String(-id - 1000000000000) : null;
};

export interface TelegramRecordLinks {
  readonly message: string | null;
  readonly parent: string | null;
  readonly conversation: string | null;
}

export const getTelegramRecordLinks = (record: TelegramIdentity): TelegramRecordLinks => {
  const empty = { message: null, parent: null, conversation: null };
  const { externalId, metadata } = record;
  const scope = parseScope(metadata['containerId']);
  if (!scope || !isMessageId(externalId)) return empty;
  const conversation = 'https://web.telegram.org/a/#' + metadata['containerId'];
  const method = metadata['collectionMethod'];
  const channel = channelLinkId(scope.peer);
  if (method === 'dom' && !hasTelegramDomEvidence(record)) return { ...empty, conversation };
  if (method === 'public-preview') {
    const username = metadata['publicChannelUsername'];
    const url = 'https://t.me/' + username + '/' + externalId;
    if (typeof username === 'string' && /^[a-z][a-z0-9_]{3,31}$/i.test(username) &&
        metadata['sourceUrl'] === url) return { ...empty, conversation, message: url };
    return { ...empty, conversation };
  }
  if (method !== 'dom' && method !== 'official-api') return { ...empty, conversation };
  if (scope.thread !== null) {
    const parentScope = parseScope(metadata['relatedContainerId']);
    const parentChannel = parentScope && parentScope.thread === null ? channelLinkId(parentScope.peer) : null;
    const postId = metadata['relatedPostId'];
    const parent = parentChannel && isMessageId(postId) ? 'https://t.me/c/' + parentChannel + '/' + postId : null;
    const message = parent && metadata['discussionPeerId'] === scope.peer && metadata['threadId'] === scope.thread
      ? parent + '?comment=' + externalId
      : channel ? 'https://t.me/c/' + channel + '/' + scope.thread + '/' + externalId : null;
    return { message, parent, conversation };
  }
  return { ...empty, conversation, message: channel ? 'https://t.me/c/' + channel + '/' + externalId : null };
};