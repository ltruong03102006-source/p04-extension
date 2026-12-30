import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import {
  ZALO_SOURCE_ID,
  normalizeZaloGroupMessage,
  scanZaloMessageView,
  type ZaloDomElementLike,
  type ZaloDomRootLike,
} from '@/collectors/adapters/zalo';
import type { SocialRecord } from '@/core/contracts';

const DEBOUNCE_MS = 1_500;
const MAX_BATCH_SIZE = 25;

const wrapElement = (el: Element): ZaloDomElementLike => ({
  tagName: el.tagName,
  id: el.id,
  textContent: el.textContent,
  getAttribute: (name: string) => el.getAttribute(name),
  querySelector: (selector: string) => {
    const found = el.querySelector(selector);
    return found ? wrapElement(found) : null;
  },
  querySelectorAll: (selector: string) =>
    Array.from(el.querySelectorAll(selector)).map(wrapElement),
  closest: (selector: string) => {
    const found = el.closest(selector);
    return found ? wrapElement(found) : null;
  },
});

const wrapRoot = (doc: Document): ZaloDomRootLike => ({
  querySelector: (selector: string) => {
    const found = doc.querySelector(selector);
    return found ? wrapElement(found) : null;
  },
  querySelectorAll: (selector: string) =>
    Array.from(doc.querySelectorAll(selector)).map(wrapElement),
});

export default defineContentScript({
  matches: ['https://chat.zalo.me/*'],
  runAt: 'document_idle',
  main() {
    const seenIds = new Set<string>();
    let lastGroupId: string | null = null;
    let debounceTimer: number | null = null;
    let active = true;

    const flush = async (): Promise<void> => {
      if (!active) {
        return;
      }
      const scan = scanZaloMessageView(wrapRoot(document), MAX_BATCH_SIZE);
      if (!scan.isGroupVerified || !scan.persistenceAllowed) {
        return;
      }
      const groupId = scan.groupId;
      if (!groupId || !groupId.startsWith('g')) {
        return;
      }
      if (lastGroupId && lastGroupId !== groupId) {
        seenIds.clear();
      }
      lastGroupId = groupId;

      const collectedAt = new Date().toISOString();
      const events: SocialRecord[] = [];
      for (const candidate of scan.candidates) {
        const msgId = candidate.externalMessageId;
        if (!msgId || seenIds.has(msgId)) {
          continue;
        }
        const record = normalizeZaloGroupMessage(
          {
            externalMessageId: msgId,
            groupId,
            groupName: scan.groupName,
            content: candidate.content,
            publishedAt: candidate.publishedAt,
            updatedAt: null,
            replyToMessageId: null,
            sharedLinks: [],
            hasMedia: false,
          },
          {
            collectedAt,
            selectorProfile: `${ZALO_SOURCE_ID}-web-v2`,
          },
        );
        if (!record) {
          continue;
        }
        seenIds.add(msgId);
        events.push(record);
        if (events.length >= MAX_BATCH_SIZE) {
          break;
        }
      }

      if (events.length === 0) {
        return;
      }

      try {
        await browser.runtime.sendMessage({
          type: 'social.dom_events',
          payload: {
            source: ZALO_SOURCE_ID,
            containerId: groupId,
            pageUrl: window.location.href,
            capturedAt: collectedAt,
            events,
          },
        });
      } catch {
        for (const ev of events) {
          if (ev.externalId) {
            seenIds.delete(ev.externalId);
          }
        }
      }
    };

    const scheduleScan = (): void => {
      if (!active) {
        return;
      }
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void flush();
      }, DEBOUNCE_MS);
    };

    const observer = new MutationObserver(() => {
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    window.addEventListener('pagehide', () => {
      active = false;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      observer.disconnect();
    });

    scheduleScan();
  },
});
