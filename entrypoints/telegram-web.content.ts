import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import {
  TELEGRAM_WEB_A_VERIFIED_SELECTORS,
  TelegramWebBatchBuffer,
  normalizeTelegramWebItem,
  type TelegramWebChatType,
} from '@/collectors/adapters/telegram';
import type { SocialRecord } from '@/core/contracts';

const DEBOUNCE_MS = 1_000;
const MESSAGE_ID_REGEX = /^\d+(?:\.\d+)?$/;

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

const parseTelegramTitleDate = (rawTitle: string | null): string | null => {
  if (!rawTitle) {
    return null;
  }
  const ms = Date.parse(rawTitle.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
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
): SocialRecord | null => {
  if (item.classList.contains(TELEGRAM_WEB_A_VERIFIED_SELECTORS.actionMessage)) {
    return null;
  }
  const messageId = item
    .getAttribute(TELEGRAM_WEB_A_VERIFIED_SELECTORS.messageIdAttribute)
    ?.trim();
  if (!messageId || !MESSAGE_ID_REGEX.test(messageId)) {
    return null;
  }

  const textNode =
    item.querySelector(TELEGRAM_WEB_A_VERIFIED_SELECTORS.text) ??
    item.querySelector('.text-content') ??
    item.querySelector('.content-inner');
  let content = '';
  if (textNode) {
    if (
      textNode.classList.contains('text-content') ||
      textNode.classList.contains('content-inner')
    ) {
      const clone = textNode.cloneNode(true) as Element;
      clone.querySelector('.MessageMeta')?.remove();
      clone.querySelector('.Reactions')?.remove();
      clone.querySelector('.message-title')?.remove();
      clone.querySelector('.message-action-buttons-container')?.remove();
      content = extractCleanText(clone);
    } else {
      content = extractCleanText(textNode);
    }
  }
  const hasMedia =
    item.querySelector('img.full-media, img.media-inner, video, .Album, .Photo') !==
    null;
  if (content.length === 0 && !hasMedia) {
    return null;
  }

  const timeNode = item.querySelector(TELEGRAM_WEB_A_VERIFIED_SELECTORS.time);
  const viewsNode = item.querySelector(TELEGRAM_WEB_A_VERIFIED_SELECTORS.views);
  const signatureNode = item.querySelector(
    TELEGRAM_WEB_A_VERIFIED_SELECTORS.signature,
  );
  const commentButton = item.querySelector(
    TELEGRAM_WEB_A_VERIFIED_SELECTORS.commentButton,
  );

  const isChannel =
    commentButton !== null ||
    viewsNode !== null ||
    peerId.startsWith('-100');
  const chatType: TelegramWebChatType = isChannel
    ? 'channel'
    : 'supergroup';

  const publishedAt = parseTelegramTitleDate(
    timeNode?.getAttribute('title') ?? null,
  );
  const { views, shares } = parseViewsAndShares(
    viewsNode?.getAttribute('title') ?? null,
  );
  const commentCountRaw = commentButton?.getAttribute('data-cnt');
  const commentCount = commentCountRaw
    ? Number.parseInt(commentCountRaw, 10)
    : Number.NaN;
  const authorSignature = signatureNode?.textContent?.trim() || null;

  const isComment = threadId !== null && messageId !== threadId;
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
      commentCount: Number.isFinite(commentCount) ? commentCount : null,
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
    const sentKeys = new Set<string>();
    let activeConversationKey: string | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;

    const getHeaderTitle = (): string | null => {
      const title = document.title.trim();
      return title.length > 0 && title !== 'Telegram' ? title : null;
    };

    const flushAndSend = async (
      pendingIds: readonly string[],
    ): Promise<void> => {
      const payload = buffer.flush(
        window.location.href,
        new Date().toISOString(),
      );
      if (!payload) {
        return;
      }
      try {
        const ack: unknown = await browser.runtime.sendMessage(payload);
        if (
          ack !== null &&
          typeof ack === 'object' &&
          'ok' in ack &&
          (ack as { readonly ok?: unknown }).ok === true
        ) {
          for (const id of pendingIds) {
            sentKeys.add(id);
          }
        }
      } catch {
        return;
      }
    };

    const scanVisibleMessages = (): void => {
      const conversation = parseConversationFromHash(window.location.hash);
      if (!conversation) {
        buffer.setActiveContainer(null);
        activeConversationKey = null;
        return;
      }
      const { peerId, threadId } = conversation;
      const conversationKey = threadId ? `${peerId}#${threadId}` : peerId;
      if (activeConversationKey !== conversationKey) {
        activeConversationKey = conversationKey;
        buffer.setActiveContainer(peerId);
        sentKeys.clear();
      }

      const nodes = Array.from(
        document.querySelectorAll(
          `${TELEGRAM_WEB_A_VERIFIED_SELECTORS.item}:not(.${TELEGRAM_WEB_A_VERIFIED_SELECTORS.actionMessage})`,
        ),
      );
      const containerName = getHeaderTitle();
      const collectedAt = new Date().toISOString();
      const pendingIds: string[] = [];

      for (const node of nodes) {
        const record = extractRecordFromItem(
          node,
          peerId,
          threadId,
          containerName,
          collectedAt,
        );
        if (!record || sentKeys.has(record.id)) {
          continue;
        }
        const enqueued = buffer.enqueue(record);
        if (enqueued.accepted) {
          pendingIds.push(record.id);
        } else if (enqueued.reason === 'queue_full') {
          break;
        }
      }

      if (pendingIds.length > 0) {
        void flushAndSend(pendingIds);
      }
    };

    const scheduleScan = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        scanVisibleMessages();
      }, DEBOUNCE_MS);
    };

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
      observer = new MutationObserver(() => {
        scheduleScan();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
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
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('beforeunload', cleanup);
    };

    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('beforeunload', cleanup);
    startObserver();
  },
});
