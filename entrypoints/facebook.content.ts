import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  resolveFacebookScope,
} from '@/collectors/adapters/facebook';
import { readFacebookDomEvents } from '@/infrastructure/browser/facebook-dom-reader';
import { SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE } from '@/infrastructure/messaging/social-events';

const DEBOUNCE_MS = 1_500;
const OBSERVED_CONTENT = `${FACEBOOK_VERIFIED_CONTENT_SELECTORS.join(',')}, [role="article"]`;

export default defineContentScript({
  matches: ['https://www.facebook.com/*'],
  runAt: 'document_idle',
  main() {
    const sentIds = new Set<string>();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;
    let scanInFlight = false;
    let pendingScan = false;
    let activeUrl = window.location.href;

    const scanVisiblePosts = async (): Promise<void> => {
      if (scanInFlight) {
        pendingScan = true;
        return;
      }
      scanInFlight = true;
      try {
        const pageUrl = window.location.href;
        const scope = resolveFacebookScope(pageUrl);
        if (scope.status !== 'verified') return;
        if (pageUrl !== activeUrl) {
          activeUrl = pageUrl;
          sentIds.clear();
        }
        const collectedAt = new Date().toISOString();
        const events = readFacebookDomEvents(document, scope, collectedAt, sentIds, SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE);
        if (events.length === 0 || pageUrl !== window.location.href) return;
        const ack: unknown = await browser.runtime.sendMessage({
          type: 'social.dom_events',
          payload: {
            source: 'facebook',
            containerId: scope.containerId,
            pageUrl,
            capturedAt: collectedAt,
            events,
          },
        });
        if (ack !== null && typeof ack === 'object' && 'ok' in ack && ack.ok === true && pageUrl === window.location.href) {
          for (const event of events) sentIds.add(event.id);
        }
      } catch {
        return;
      } finally {
        scanInFlight = false;
        if (pendingScan) {
          pendingScan = false;
          scheduleScan();
        }
      }
    };

    const scheduleScan = (): void => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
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
      pendingScan = false;
      observer?.disconnect();
      observer = null;
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('beforeunload', cleanup);
    };

    if (document.body) {
      observer = new MutationObserver((mutations) => {
        const relevant = mutations.some((mutation) =>
          Boolean(mutation.target.parentElement?.closest(OBSERVED_CONTENT)) ||
          (mutation.target instanceof Element && mutation.target.matches(OBSERVED_CONTENT)) ||
          Array.from(mutation.addedNodes).some((node) =>
            node instanceof Element && (
              node.matches(OBSERVED_CONTENT) || node.querySelector(OBSERVED_CONTENT) !== null
            ),
          ),
        );
        if (relevant) scheduleScan();
      });
      observer.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      scheduleScan();
    }
    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('beforeunload', cleanup);
  },
});
