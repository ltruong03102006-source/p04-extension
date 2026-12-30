import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { TelegramAutoCommentWalker } from '@/infrastructure/browser/telegram-auto-comment-walker';
import { socialDomEventAckSchema, socialScanRequestedMessageSchema, telegramScopeResponseSchema, type TelegramDomScope } from '@/infrastructure/messaging/social-events';
import {
  TELEGRAM_WEB_A_VERIFIED_SELECTORS,
  selectTelegramWebConversationItems,
  selectTelegramWebMessageBody,
  readTelegramWebReactions,
  readTelegramWebTimestamp,
  selectVerifiedTelegramThreadItems,
  TelegramWebBatchBuffer,
  normalizeTelegramWebItem,
  type TelegramWebChatType,
} from '@/collectors/adapters/telegram';
import type { SocialRecord } from '@/core/contracts';
import { TELEGRAM_DOM_PROVENANCE_VERSION } from '@/core/contracts/telegram-provenance';

const DEBOUNCE_MS = 1_000;
const MESSAGE_ID_REGEX = /^[1-9]\d*$/;

const parseConversationFromHash = (
  hash: string,
): { readonly peerId: string; readonly threadId: string | null } | null => {
  const cleaned = hash.replace(/^#/, '').trim();
  const peerMatch = /^(-\d+)/.exec(cleaned);
  const peerId = peerMatch?.[1];
  if (!peerId) {
    return null;
  }
  const threadMatch = /^-\d+_(\d+)|[?&]thread=(\d+)/i.exec(cleaned);
  return {
    peerId,
    threadId: threadMatch?.[1] ?? threadMatch?.[2] ?? null,
  };
};

const extractCleanText = (node: Element): string => {
  const parts: string[] = [];
  const walk = (current: Node): void => {
    if (current.nodeType === Node.TEXT_NODE) {
      const value = current.textContent ?? '';
      if (value.length > 0) {
        parts.push(value);
      }
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = current as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      parts.push('\n');
      return;
    }
    if (tag === 'img') {
      const alt = el.getAttribute('alt');
      if (alt) {
        parts.push(alt);
      }
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };
  walk(node);
  return parts
    .join('')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};


const parseViewsAndShares = (
  rawTitle: string | null,
): { readonly views: number | null; readonly shares: number | null } => {
  if (!rawTitle) {
    return { views: null, shares: null };
  }
  const viewsMatch = /Views:\s*([\d,]+)/i.exec(rawTitle);
  const sharesMatch = /Shares:\s*([\d,]+)/i.exec(rawTitle);
  const views = viewsMatch?.[1]
    ? Number.parseInt(viewsMatch[1].replace(/,/g, ''), 10)
    : Number.NaN;
  const shares = sharesMatch?.[1]
    ? Number.parseInt(sharesMatch[1].replace(/,/g, ''), 10)
    : Number.NaN;
  return {
    views: Number.isFinite(views) ? views : null,
    shares: Number.isFinite(shares) ? shares : null,
  };
};

const extractRecordFromItem = (
  item: Element,
  peerId: string,
  threadId: string | null,
  containerName: string | null,
  collectedAt: string,
  scope: TelegramDomScope,
): SocialRecord | null => {
  if (item.classList.contains(TELEGRAM_WEB_A_VERIFIED_SELECTORS.actionMessage)) {
    return null;
  }
  const messageId = item
    .getAttribute(TELEGRAM_WEB_A_VERIFIED_SELECTORS.messageIdAttribute)
    ?.trim();
  if (!messageId || !MESSAGE_ID_REGEX.test(messageId) || item.id !== 'message-'+messageId) {
    return null;
  }

  const body = selectTelegramWebMessageBody(item);
  if (!body) return null;
  const textNode = body.text;
  const content = textNode ? extractCleanText(textNode) : '';
  const hasMedia = body.hasMedia;
  if (!content && !hasMedia) return null;


  const viewsNode = item.querySelector(TELEGRAM_WEB_A_VERIFIED_SELECTORS.views);
  const signatureNode = item.querySelector(
    TELEGRAM_WEB_A_VERIFIED_SELECTORS.signature,
  );
  const commentButton = item.querySelector(
    TELEGRAM_WEB_A_VERIFIED_SELECTORS.commentButton,
  );

  const chatType: TelegramWebChatType = scope.containerType==='channel'
    ? 'channel'
    : 'supergroup';

  const timestamp = readTelegramWebTimestamp(item,collectedAt);
  const publishedAt = timestamp.publishedAt;
  const { views, shares } = parseViewsAndShares(
    viewsNode?.getAttribute('title') ?? null,
  );
  const commentCountRaw = commentButton?.getAttribute('data-cnt');
  const commentCount = commentCountRaw
    ? Number.parseInt(commentCountRaw, 10)
    : Number.NaN;
  const authorSignature = signatureNode?.textContent?.trim() || null;

  if (scope.containerType === 'thread' && (!threadId || messageId === threadId)) return null;
  const isComment = (scope.containerType==='channel' || scope.containerType==='thread') && threadId !== null && messageId !== threadId;
  const normalized = normalizeTelegramWebItem(
    {
      externalId: messageId,
      webChatId: peerId,
      containerName,
      chatType,
      isComment,
      threadId,
      text: content.length > 0 ? content : null,
      publishedAt,
      updatedAt: null,
      replyToMessageId: null,
      hasMedia,
      isEdited: false,
      sourceUrl: threadId
        ? `https://web.telegram.org/a/#${peerId}_${threadId}?msg=${messageId}`
        : `https://web.telegram.org/a/#${peerId}?msg=${messageId}`,
    },
    {
      collectedAt,
      selectorProfile: 'web-a-verified',
      ...(scope.containerType === 'thread' ? {discussion:scope} : {}),
    },
  );
  if (!normalized) {
    return null;
  }

  return {
    ...normalized,
    metadata: {
      ...normalized.metadata,
      viewCount: views,
      shareCount: shares,
      commentCount: Number.isSafeInteger(commentCount) && commentCount >= 0 ? commentCount : null,
      reactions: readTelegramWebReactions(item),
      domListKey: item.closest('.MessageList[data-list-key]')?.getAttribute('data-list-key') ?? null,
      domElementId: item.id,
      domBodyVersion: TELEGRAM_DOM_PROVENANCE_VERSION,
      publishedAtPrecision: timestamp.precision,
      authorSignature,
      elementRole: textNode?.getAttribute('role') ?? null,
    },
  };
};

export default defineContentScript({
  matches: ['https://web.telegram.org/*'],
  runAt: 'document_idle',
  main() {
    const buffer = new TelegramWebBatchBuffer();
    const sentKeys = new Map<string,string>();
    const fingerprint=(record:SocialRecord)=>JSON.stringify([record.containerName,record.content,record.sourceUrl,record.publishedAt,record.updatedAt,record.metadata['hasMedia'],record.metadata['commentCount'],record.metadata['reactions'],record.metadata['viewCount'],record.metadata['shareCount']]);
    let scanInFlight=false;
    let pendingScan=false;
    let activeConversationKey: string | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;


    const flushAndSend = async (
      pendingRecords: readonly SocialRecord[],
      conversationKey:string,
    ): Promise<boolean> => {
      const payload = buffer.flush(
        window.location.href,
        new Date().toISOString(),
      );
      if (!payload) {
        return false;
      }
      try {
        const ack=z.object({ok:z.literal(true),data:socialDomEventAckSchema}).strict().safeParse(await browser.runtime.sendMessage(payload));
        if (ack.success&&ack.data.data.receivedCount===pendingRecords.length&&ack.data.data.failedCount===0&&ack.data.data.rejectedCount===0&&ack.data.data.quarantinedCount===0) {
          if(activeConversationKey===conversationKey){
            for (const record of pendingRecords) sentKeys.set(record.id,fingerprint(record));
            while(sentKeys.size>1000){const first=sentKeys.keys().next().value;if(first===undefined)break;sentKeys.delete(first);}
            return true;
          }
        }
      } catch {
        return false;
      }
      return false;
    };

    const scanVisibleMessages = async (allowedContainerIds?: ReadonlySet<string>, allowAuto=true): Promise<boolean> => {
      if(scanInFlight){pendingScan=true;return false;}
      scanInFlight=true;
      try{
      const conversation = parseConversationFromHash(window.location.hash);
      if (!conversation) {
        buffer.setActiveContainer(null);
        activeConversationKey = null;
        return false;
      }
      const { peerId, threadId } = conversation;

      const pageUrl=window.location.href;
      const scope=telegramScopeResponseSchema.safeParse(await browser.runtime.sendMessage({type:'social.telegram_scope',pageUrl}));
      if(!scope.success||window.location.href!==pageUrl)return false;
      const verifiedScope = scope.data.scope;
      const expectedScope = verifiedScope.containerType==='thread' ? peerId + '_' + threadId : peerId;
      if (verifiedScope.containerId!==expectedScope || (allowedContainerIds && !allowedContainerIds.has(expectedScope))) return false;
      const conversationKey = threadId ? `${peerId}#${threadId}` : peerId;
      if (activeConversationKey !== conversationKey) {
        activeConversationKey = conversationKey;
        buffer.setActiveContainer(verifiedScope.containerId);
        sentKeys.clear();
      }

      const nodes = [...(threadId !== null
        ? selectVerifiedTelegramThreadItems(document,peerId,threadId)
        : selectTelegramWebConversationItems(document,peerId))].reverse();
      const containerName = verifiedScope.displayName;
      const collectedAt = new Date().toISOString();
      const pendingRecords: SocialRecord[] = [];
      let hasUnsentItems = false;

      for (const node of nodes) {
        const record = extractRecordFromItem(
          node,
          peerId,
          threadId,
          containerName,
          collectedAt,
          verifiedScope,
        );
        if (!record || sentKeys.get(record.id)===fingerprint(record)) {
          continue;
        }
        const enqueued = buffer.enqueue(record);
        if (enqueued.accepted) {
          pendingRecords.push(record);
        } else if (enqueued.reason === 'queue_full') {
          hasUnsentItems = true;
          break;
        }
      }

      if (pendingRecords.length > 0) {
        const acknowledged = await flushAndSend(pendingRecords,conversationKey);
        if (!acknowledged)return false;
        if (hasUnsentItems && sentKeys.size < 1000 && window.location.href === pageUrl) {
          pendingScan = true;
          return false;
        }
      }
      if(allowAuto&&verifiedScope.containerType==='channel'&&verifiedScope.autoComments&&nodes.length>0&&window.location.href===pageUrl){
        void autoWalker.run(peerId);
      }
      return nodes.length>0;
      }catch{return false;}finally{scanInFlight=false;if(pendingScan){pendingScan=false;scheduleScan();}}
    };

    const scheduleScan = (): void => {
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void scanVisibleMessages();
      }, DEBOUNCE_MS);
    };

    const autoWalker=new TelegramAutoCommentWalker({request:message=>browser.runtime.sendMessage(message),collect:()=>scanVisibleMessages(undefined,false),schedule:scheduleScan,isPersisted:(scopeId,id)=>sentKeys.has('telegram:comment:'+scopeId+':'+id),canStart:()=>document.readyState!=='loading'});
    const onUserInput=(event:Event):void=>autoWalker.noteUserInput(event);
    const inputEvents=['pointerdown','keydown','wheel','touchstart'] as const;
    for(const event of inputEvents)document.addEventListener(event,onUserInput,true);

    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const parsed = socialScanRequestedMessageSchema.safeParse(message);
      if (!parsed.success || sender.id !== browser.runtime.id || parsed.data.source !== 'telegram') {
        return false;
      }
      void scanVisibleMessages(new Set(parsed.data.containerIds));
      sendResponse({ok:true});return false;
    });

    const onHashChange = (): void => {
      activeConversationKey = null;
      buffer.setActiveContainer(null);
      sentKeys.clear();
      scheduleScan();
    };

    const startObserver = (): void => {
      if (!document.body) {
        return;
      }
      observer = new MutationObserver((mutations) => {
        const selector='.MessageList[data-list-key], div.message-list-item';
        if(mutations.some(mutation=>{
          const target=mutation.target instanceof Element?mutation.target:mutation.target.parentElement;
          return Boolean(target?.closest(selector)) ||
            Array.from(mutation.addedNodes).some(node=>node instanceof Element&&(node.matches(selector)||node.querySelector(selector)!==null));
        }))scheduleScan();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [TELEGRAM_WEB_A_VERIFIED_SELECTORS.messageIdAttribute,'data-list-key','id','title','data-cnt'],
      });
      scheduleScan();
    };

    const cleanup = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      observer?.disconnect();
      observer = null;
      buffer.teardown();
      for(const event of inputEvents)document.removeEventListener(event,onUserInput,true);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('focus',scheduleScan);
      document.removeEventListener('visibilitychange',scheduleScan);
      window.removeEventListener('beforeunload', cleanup);
    };

    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('focus',scheduleScan);
    document.addEventListener('visibilitychange',scheduleScan);
    window.addEventListener('beforeunload', cleanup);
    startObserver();
  },
});
