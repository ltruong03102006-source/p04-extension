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
const ZALO_OWNER_ATTRIBUTES = ['data-conversation-id', 'data-thread-id', 'data-group-id', 'data-chat-id'] as const;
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
  readonly ownerId?: string;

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
        '.reply-message', '.quote-message', '.message-quote', '.message-preview', 'button', '[role=button]',
      ])
    ) {
      continue;
    }
    const nearestMessage = node.closest(ZALO_VERIFIED_SELECTORS.messageItem);
    if ((nearestMessage !== null && nearestMessage.id !== container.id) || node.querySelectorAll(ZALO_VERIFIED_SELECTORS.messageText).length > 0) continue;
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
  if (!timeNode || isInsideExcludedContainer(timeNode,[ZALO_PREVIEW_TIME_SELECTOR,'.reply-message','.quote-message','.message-quote','.message-preview'])) {
    return null;
  }
  const value = timeNode.textContent?.trim() ?? '';
  return /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
};

const ownerValues = (element: ZaloDomElementLike): readonly string[] => {
  const ids = ZALO_OWNER_ATTRIBUTES.flatMap(attribute => {
    const value = element.getAttribute(attribute)?.trim();
    const ancestor = element.closest('['+attribute+']')?.getAttribute(attribute)?.trim();
    return [value,ancestor].filter((id):id is string => Boolean(id));
  });
  return [...new Set(ids)];
};

const readOwner = (element: ZaloDomElementLike): string | null => {
  const ids=ownerValues(element);
  return ids.length===1 ? ids[0]??null : null;
};

const resolveMessageView = (root: ZaloDomRootLike): ZaloDomElementLike | null => {
  const inner=root.querySelectorAll(ZALO_MESSAGE_VIEW_INNER_SELECTOR);
  const outer=root.querySelectorAll(ZALO_MESSAGE_VIEW_SELECTOR);
  if(inner.length>1 || outer.length>1)return null;
  return root.querySelector(ZALO_MESSAGE_VIEW_INNER_SELECTOR)??root.querySelector(ZALO_MESSAGE_VIEW_SELECTOR);
};

export const resolveZaloMessageViewOwner = (root: ZaloDomRootLike): string | null => {
  const view = resolveMessageView(root);
  return view ? readOwner(view) : null;
};

const parsePublishedAt = (rawDate: string | null, sendTime: string | null, observedAt: string): string | null => {
  if (!rawDate || !sendTime) return null;
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(observed)) return null;
  const clock = /^(\d{1,2}):(\d{2})$/.exec(sendTime);
  if (!clock) return null;
  const hours = Number(clock[1]), minutes = Number(clock[2]);
  if (hours > 23 || minutes > 59) return null;
  const current = new Date(observed);
  const currentDate = rawDate.trim().toLocaleLowerCase('vi-VN');
  let year:number, month:number, date:number;
  if (currentDate === 'hôm nay' || currentDate === 'today' || currentDate === 'hôm qua' || currentDate === 'yesterday') {
    if (currentDate === 'hôm qua' || currentDate === 'yesterday') current.setDate(current.getDate()-1);
    year=current.getFullYear();month=current.getMonth()+1;date=current.getDate();
  } else {
    const match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(currentDate);
    if(!match)return null;
    year=Number(match[3]);month=Number(match[2]);date=Number(match[1]);
  }
  const value=new Date(year,month-1,date,hours,minutes,0);
  return value.getFullYear()===year && value.getMonth()===month-1 && value.getDate()===date &&
    value.getHours()===hours && value.getMinutes()===minutes && value.getTime()<=observed+60_000
    ? value.toISOString():null;
};

export const resolveActiveZaloConversation = (
  root: ZaloDomRootLike,
): {
  readonly activeConversationSelected: boolean;
  readonly conversationId: string | null;
} => {
  const selected = root.querySelectorAll(ZALO_VERIFIED_SELECTORS.conversationHeader);
  const selectedConversation = selected.length>1 ? null : root.querySelector(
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
  observedAt = new Date().toISOString(),
): ZaloDomScanResult => {
  const conversation = resolveActiveZaloConversation(root);
  const messageView=resolveMessageView(root);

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

  const rawMessageId = (container: ZaloDomElementLike): string => container.getAttribute('id')?.trim() || container.id.trim();
  const counts = new Map<string,number>();
  for(const container of allContainers) {
    const id=rawMessageId(container);
    if(id)counts.set(id,(counts.get(id)??0)+1);
  }
  const dates = new Map<string,string>();
  let precedingDate:string|null=null;
  for(const node of messageView.querySelectorAll(ZALO_BLOCK_DATE_SELECTOR+', '+ZALO_VERIFIED_SELECTORS.messageItem)) {
    if(node.closest(ZALO_BLOCK_DATE_SELECTOR)!==null) {
      if(node.closest(ZALO_VERIFIED_SELECTORS.messageItem)!==null) continue;
      precedingDate=node.textContent?.trim()||null;
      continue;
    }
    const id=rawMessageId(node);
    if(id && precedingDate && counts.get(id)===1)dates.set(id,precedingDate);
  }
  const owner = readOwner(messageView);
  const isGroup = /^g\d+$/.test(conversation.conversationId ?? '');
  const isVerifiedGroup = isGroup && owner===conversation.conversationId;
  const selected = root.querySelectorAll(ZALO_VERIFIED_SELECTORS.conversationHeader);
  const selectedConversation = selected.length>1 ? null : root.querySelector(
    ZALO_VERIFIED_SELECTORS.conversationHeader,
  );
  const groupName = isVerifiedGroup ? selectedConversation?.textContent?.trim() || null : null;
  const candidates: ZaloDomMessageCandidate[] = [];
  let unresolvedIdentityCount = 0;
  let skippedEmptyCount = 0;

  for (const container of boundedContainers) {
    const rawId = rawMessageId(container);
    const externalMessageId = rawId.length > 0 ? rawId : null;
    if (!externalMessageId) {
      unresolvedIdentityCount += 1;
    } else if (counts.get(externalMessageId)!==1) {
      unresolvedIdentityCount += 1;
      continue;
    }
    const ownerVerified = isVerifiedGroup && ownerValues(container).every(id=>id===owner);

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
      publishedAt: externalMessageId ? parsePublishedAt(dates.get(externalMessageId)??null,rawSendTime,observedAt) : null,
      hasReaction,
      identityConfidence: ownerVerified && externalMessageId ? 'high' : 'unverified',
      ...(ownerVerified && owner ? {ownerId:owner} : {}),
    });
  }

  return {
    activeConversationSelected: conversation.activeConversationSelected,
    conversationType: isGroup ? 'group' : conversation.activeConversationSelected ? 'private' : 'unknown',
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
  if (!groupId || !/^g\d+$/.test(groupId) || candidate.identityConfidence !== 'high' || candidate.ownerId!==groupId) {
    return null;
  }
  const record=normalizeZaloGroupMessage({
    externalMessageId: candidate.externalMessageId,
    groupId,
    groupName,
    content: candidate.content,
    publishedAt: candidate.publishedAt,
    updatedAt: null,
    replyToMessageId: null,
    sharedLinks: [],
    hasMedia: false,
  }, { collectedAt, selectorProfile: ZALO_SOURCE_ID+'-web-v2' });
  return record ? {...record,metadata:{...record.metadata,domConversationId:groupId,domElementId:candidate.externalMessageId,publishedAtPrecision:candidate.publishedAt?'minute':null}} : null;
};
