import { normalizeZaloGroupMessage, ZALO_SOURCE_ID, type ZaloSelectorConfig } from './zalo-parser';
import type { SocialRecord } from '@/core/contracts';

export const ZALO_VERIFIED_SELECTORS: ZaloSelectorConfig = {
  profile: 'zalo-web-v2',
  conversationHeader: '.conv-item.selected',
  messageItem: '.chat-message.chat-message-v2',
  messageIdAttribute: 'id',
  messageText: 'span.text',
  timestampElement: '.card-send-time__sendTime',
};

export const ZALO_MESSAGE_VIEW_SELECTOR = '.message-view__scroll';
export const ZALO_MESSAGE_VIEW_INNER_SELECTOR = '.message-view__scroll__inner';
export const ZALO_BLOCK_DATE_SELECTOR = '.block-date';
export const ZALO_SENDER_NAME_SELECTOR = '.message-sender-name-wrapper';
export const ZALO_REACTION_SELECTOR = '.message-reaction-container';
export const ZALO_PREVIEW_TIME_SELECTOR = '.preview-time';
export const ZALO_CONVERSATION_ITEM_WITH_ID_SELECTOR =
  '.msg-item[anim-data-id]';

export interface ZaloDomElementLike {
  readonly tagName: string;
  readonly id: string;
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): ZaloDomElementLike | null;
  querySelectorAll(selector: string): readonly ZaloDomElementLike[];
  closest(selector: string): ZaloDomElementLike | null;
}

export interface ZaloDomRootLike {
  querySelector(selector: string): ZaloDomElementLike | null;
  querySelectorAll(selector: string): readonly ZaloDomElementLike[];
}

export interface ZaloDomMessageCandidate {
  readonly externalMessageId: string | null;
  readonly textFragments: readonly string[];
  readonly content: string | null;
  readonly senderName: string | null;
  readonly rawSendTime: string | null;
  readonly publishedAt: string | null;
  readonly hasReaction: boolean;
  readonly identityConfidence: 'high' | 'unverified';
}

export interface ZaloDomScanResult {
  readonly activeConversationSelected: boolean;
  readonly conversationType: 'group' | 'private' | 'unknown';
  readonly diagnosticReason: 'ZALO_GROUP_IDENTITY_UNVERIFIED' | null;
  readonly groupId: string | null;
  readonly groupName: string | null;
  readonly isGroupVerified: boolean;
  readonly persistenceAllowed: boolean;
  readonly candidates: readonly ZaloDomMessageCandidate[];
  readonly unresolvedIdentityCount: number;
  readonly skippedEmptyCount: number;
}

const isInsideExcludedContainer = (
  element: ZaloDomElementLike,
  selectors: readonly string[],
): boolean => {
  for (const selector of selectors) {
    if (element.closest(selector) !== null) {
      return true;
    }
  }
  return false;
};

const extractTextFragments = (
  container: ZaloDomElementLike,
): readonly string[] => {
  const nodes = container.querySelectorAll(ZALO_VERIFIED_SELECTORS.messageText);
  const fragments: string[] = [];
  for (const node of nodes) {
    if (
      isInsideExcludedContainer(node, [
        ZALO_SENDER_NAME_SELECTOR,
        ZALO_REACTION_SELECTOR,
        ZALO_VERIFIED_SELECTORS.timestampElement,
        ZALO_PREVIEW_TIME_SELECTOR,
      ])
    ) {
      continue;
    }
    const text = node.textContent?.trim() ?? '';
    if (text.length > 0) {
      fragments.push(text);
    }
  }
  return fragments;
};

const extractSendTime = (container: ZaloDomElementLike): string | null => {
  const timeNode = container.querySelector(
    ZALO_VERIFIED_SELECTORS.timestampElement,
  );
  if (!timeNode || timeNode.closest(ZALO_PREVIEW_TIME_SELECTOR) !== null) {
    return null;
  }
  const value = timeNode.textContent?.trim() ?? '';
  return /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
};

export const resolveActiveZaloConversation = (
  root: ZaloDomRootLike,
): {
  readonly activeConversationSelected: boolean;
  readonly conversationId: string | null;
} => {
  const selectedConversation = root.querySelector(
    ZALO_VERIFIED_SELECTORS.conversationHeader,
  );
  if (!selectedConversation) {
    return {
      activeConversationSelected: false,
      conversationId: null,
    };
  }
  const msgItem = selectedConversation.closest(
    ZALO_CONVERSATION_ITEM_WITH_ID_SELECTOR,
  );
  const rawAnimId = msgItem?.getAttribute('anim-data-id')?.trim() ?? '';
  return {
    activeConversationSelected: true,
    conversationId: rawAnimId.length > 0 ? rawAnimId : null,
  };
};

export const scanZaloMessageView = (
  root: ZaloDomRootLike,
  maxMessages = 20,
): ZaloDomScanResult => {
  const conversation = resolveActiveZaloConversation(root);
  const messageView =
    root.querySelector(ZALO_MESSAGE_VIEW_INNER_SELECTOR) ??
    root.querySelector(ZALO_MESSAGE_VIEW_SELECTOR);

  if (!messageView) {
    return {
      activeConversationSelected: conversation.activeConversationSelected,
      conversationType: 'unknown',
      diagnosticReason: 'ZALO_GROUP_IDENTITY_UNVERIFIED',
      groupId: conversation.conversationId,
      groupName: null,
      isGroupVerified: false,
      persistenceAllowed: false,
      candidates: [],
      unresolvedIdentityCount: 0,
      skippedEmptyCount: 0,
    };
  }

  const allContainers = messageView.querySelectorAll(
    ZALO_VERIFIED_SELECTORS.messageItem,
  );
  const limit = Math.max(1, Math.min(maxMessages, 100));
  const boundedContainers =
    allContainers.length > limit
      ? allContainers.slice(allContainers.length - limit)
      : allContainers;

  const seenIds = new Set<string>();
  const isVerifiedGroup = /^g\d+$/.test(conversation.conversationId ?? '');
  const selectedConversation = root.querySelector(
    ZALO_VERIFIED_SELECTORS.conversationHeader,
  );
  const groupName = isVerifiedGroup ? selectedConversation?.textContent?.trim() || null : null;
  const candidates: ZaloDomMessageCandidate[] = [];
  let unresolvedIdentityCount = 0;
  let skippedEmptyCount = 0;

  for (const container of boundedContainers) {
    const rawId = container.getAttribute('id')?.trim() || container.id.trim();
    const externalMessageId = rawId.length > 0 ? rawId : null;
    if (!externalMessageId) {
      unresolvedIdentityCount += 1;
    } else if (seenIds.has(externalMessageId)) {
      continue;
    } else {
      seenIds.add(externalMessageId);
    }

    const textFragments = extractTextFragments(container);
    const content = textFragments.length > 0 ? textFragments.join('\n') : null;
    if (!content) {
      skippedEmptyCount += 1;
      continue;
    }

    const senderNode = container.querySelector(ZALO_SENDER_NAME_SELECTOR);
    const senderName = senderNode?.textContent?.trim() || null;
    const rawSendTime = extractSendTime(container);
    const hasReaction =
      container.querySelector(ZALO_REACTION_SELECTOR) !== null;

    candidates.push({
      externalMessageId,
      textFragments,
      content,
      senderName,
      rawSendTime,
      publishedAt: null,
      hasReaction,
      identityConfidence: isVerifiedGroup && externalMessageId ? 'high' : 'unverified',
    });
  }

  return {
    activeConversationSelected: conversation.activeConversationSelected,
    conversationType: isVerifiedGroup ? 'group' : conversation.activeConversationSelected ? 'private' : 'unknown',
    diagnosticReason: isVerifiedGroup ? null : 'ZALO_GROUP_IDENTITY_UNVERIFIED',
    groupId: conversation.conversationId,
    groupName,
    isGroupVerified: isVerifiedGroup,
    persistenceAllowed: isVerifiedGroup,
    candidates,
    unresolvedIdentityCount,
    skippedEmptyCount,
  };
};

export const normalizeZaloDomCandidate = (
  candidate: ZaloDomMessageCandidate,
  groupId: string | null,
  groupName: string | null,
  collectedAt: string,
): SocialRecord | null => {
  if (!groupId || !/^g\d+$/.test(groupId) || candidate.identityConfidence !== 'high') {
    return null;
  }
  return normalizeZaloGroupMessage({
    externalMessageId: candidate.externalMessageId,
    groupId,
    groupName,
    content: candidate.content,
    publishedAt: candidate.publishedAt,
    updatedAt: null,
    replyToMessageId: null,
    sharedLinks: [],
    hasMedia: false,
  }, { collectedAt, selectorProfile: `${ZALO_SOURCE_ID}-web-v2` });
};
