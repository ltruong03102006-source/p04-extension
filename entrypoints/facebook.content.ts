import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  FACEBOOK_VIRTUALIZED_ATTR,
  dedupeElementsByIdentity,
  parseFacebookDomCandidate,
  parseFacebookDomComment,
} from '@/collectors/adapters/facebook';
import type { SocialRecord } from '@/core/contracts';

const DEBOUNCE_MS = 1_500;
const MAX_BATCH_SIZE = 25;

const resolveContainerFromUrl = (
  rawUrl: string,
): {
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
} | null => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname !== 'www.facebook.com') {
      return null;
    }
    const groupMatch = /^\/groups\/([^/]+)/i.exec(parsed.pathname);
    if (groupMatch?.[1]) {
      return {
        containerId: groupMatch[1],
        containerType: 'group',
      };
    }
    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    const first = segments[0];
    if (
      !first ||
      first === 'home.php' ||
      first === 'watch' ||
      first === 'marketplace' ||
      first === 'notifications' ||
      first === 'messages' ||
      first === 'profile.php'
    ) {
      return null;
    }
    return {
      containerId: first,
      containerType: 'page',
    };
  } catch {
    return null;
  }
};

const findPostContainer = (messageEl: Element): {
  readonly container: Element;
  readonly isVirtualized: boolean;
  readonly messageCount: number;
} => {
  let current: Element | null = messageEl.parentElement;
  let lastSingle: Element = messageEl.parentElement ?? messageEl;
  let virtualized = false;

  while (current && current !== document.body) {
    if (current.hasAttribute(FACEBOOK_VIRTUALIZED_ATTR)) {
      virtualized = true;
    }
    const messageMatches = dedupeElementsByIdentity(
      FACEBOOK_VERIFIED_CONTENT_SELECTORS.flatMap((selector) =>
        Array.from(current?.querySelectorAll(selector) ?? []),
      ),
    );
    if (messageMatches.length > 1) {
      break;
    }
    const hasPostLink =
      current.querySelector('a[href*="/posts/"], a[href*="/permalink/"]') !==
      null;
    lastSingle = current;
    if (hasPostLink) {
      return {
        container: current,
        isVirtualized:
          virtualized ||
          current.closest(`[${FACEBOOK_VIRTUALIZED_ATTR}]`) !== null,
        messageCount: messageMatches.length,
      };
    }
    current = current.parentElement;
  }

  return {
    container: lastSingle,
    isVirtualized: virtualized,
    messageCount: 1,
  };
};

export default defineContentScript({
  matches: ['https://www.facebook.com/*'],
  runAt: 'document_idle',
  main() {
    const sentIds = new Set<string>();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;
    let activeUrl = window.location.href;

    const scanVisiblePosts = async (): Promise<void> => {
      const target = resolveContainerFromUrl(window.location.href);
      if (!target) {
        return;
      }
      if (window.location.href !== activeUrl) {
        activeUrl = window.location.href;
        sentIds.clear();
      }

      const rawElements = FACEBOOK_VERIFIED_CONTENT_SELECTORS.flatMap(
        (selector) => Array.from(document.querySelectorAll(selector)),
      );
      const uniqueMessages = dedupeElementsByIdentity(rawElements);
      const collectedAt = new Date().toISOString();
      const events: SocialRecord[] = [];

      for (const el of uniqueMessages) {
        if (events.length >= MAX_BATCH_SIZE) {
          break;
        }
        const text = el.textContent?.trim() ?? '';
        const { container, isVirtualized, messageCount } =
          findPostContainer(el);
        const linkNodes = Array.from(
          container.querySelectorAll<HTMLAnchorElement>('a[href]'),
        );
        const candidateLinks = linkNodes.map((anchor) => anchor.href);
        const timestampLink = linkNodes.find(
          (anchor) =>
            (anchor.href.includes('/posts/') ||
              anchor.href.includes('/permalink/')) &&
            (anchor.getAttribute('aria-label') ||
              anchor.textContent?.trim()),
        );
        const timestampText =
          timestampLink?.getAttribute('aria-label') ??
          timestampLink?.textContent?.trim() ??
          null;
        const parsed = parseFacebookDomCandidate({
          containerId: target.containerId,
          containerType: target.containerType,
          containerName: document.title.trim() || null,
          contentText: text,
          candidateLinks,
          timestampText,
          messageElementCount: messageCount,
          isPlaceholder: text.length === 0,
          isVirtualizedBoundary: isVirtualized,
          hasMedia: container.querySelector('img, video') !== null,
          collectedAt,
        });
        if (parsed.status !== 'parsed' || sentIds.has(parsed.record.id)) {
          continue;
        }
        events.push({
          ...parsed.record,
          metadata: {
            ...parsed.record.metadata,
            elementRole: el.getAttribute('role'),
          },
        });
      }

      if (events.length < MAX_BATCH_SIZE) {
        const commentArticles = Array.from(
          document.querySelectorAll<HTMLElement>('div[role="article"]'),
        );
        for (const article of commentArticles) {
          if (events.length >= MAX_BATCH_SIZE) {
            break;
          }
          const commentLink = article.querySelector<HTMLAnchorElement>(
            'a[href*="/posts/"][href*="comment_id="], a[href*="/permalink/"][href*="comment_id="]',
          );
          if (!commentLink) {
            continue;
          }
          const textBlocks = Array.from(
            article.querySelectorAll<HTMLElement>('div[dir="auto"]'),
          )
            .map((node) => node.textContent?.trim() ?? '')
            .filter((text) => text.length > 0);
          const contentText = textBlocks.join('\n').trim();
          const commentRecord = parseFacebookDomComment({
            containerId: target.containerId,
            containerName: document.title.trim() || null,
            commentPermalink: commentLink.href,
            contentText,
            ariaLabel: article.getAttribute('aria-label'),
            collectedAt,
          });
          if (!commentRecord || sentIds.has(commentRecord.id)) {
            continue;
          }
          events.push(commentRecord);
        }
      }

      if (events.length === 0) {
        return;
      }

      try {
        const ack: unknown = await browser.runtime.sendMessage({
          type: 'social.dom_events',
          payload: {
            source: 'facebook',
            containerId: target.containerId,
            pageUrl: window.location.href,
            capturedAt: collectedAt,
            events,
          },
        });
        if (
          ack !== null &&
          typeof ack === 'object' &&
          'ok' in ack &&
          (ack as { readonly ok?: unknown }).ok === true
        ) {
          for (const event of events) {
            sentIds.add(event.id);
          }
        }
      } catch {
        return;
      }
    };

    const scheduleScan = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void scanVisiblePosts();
      }, DEBOUNCE_MS);
    };

    const cleanup = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      observer?.disconnect();
      observer = null;
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('beforeunload', cleanup);
    };

    if (document.body) {
      observer = new MutationObserver(() => {
        scheduleScan();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });
      scheduleScan();
    }
    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('beforeunload', cleanup);
  },
});
