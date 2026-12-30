import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
} from '@/collectors/adapters/facebook';
import { readFacebookDomEvents } from '@/infrastructure/browser/facebook-dom-reader';
import { SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE, facebookScopeResponseSchema, socialScanRequestedMessageSchema, socialDomEventAckSchema } from '@/infrastructure/messaging/social-events';

const DEBOUNCE_MS = 1_500;
const OBSERVED_CONTENT = `${FACEBOOK_VERIFIED_CONTENT_SELECTORS.join(',')}, [role="article"]`;

export default defineContentScript({
  matches: ['https://www.facebook.com/*'],
  runAt: 'document_idle',
  main() {
    const observed = new Map<string,string>();
    const fingerprint=(record:import('@/core/contracts').SocialRecord)=>JSON.stringify([record.containerName,record.content,record.sourceUrl,record.publishedAt,record.updatedAt,record.metadata['hasMedia']]);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;
    let scanInFlight = false;
    let pendingScan = false;
    let activeUrl = window.location.href;

    const scanVisiblePosts = async (allowedContainerIds?: ReadonlySet<string>): Promise<void> => {
      if (scanInFlight) {
        pendingScan = true;
        return;
      }
      scanInFlight = true;
      try {
        const pageUrl = window.location.href;
        const response=facebookScopeResponseSchema.safeParse(await browser.runtime.sendMessage({type:'social.facebook_scope',pageUrl}));
        if(!response.success||pageUrl!==window.location.href)return;
        const scope=response.data.scope;
        if (allowedContainerIds && !allowedContainerIds.has(scope.containerId)) return;
        if (pageUrl !== activeUrl) {
          activeUrl = pageUrl;
          observed.clear();
        }
        const collectedAt = new Date().toISOString();
        const events = readFacebookDomEvents(document, scope, collectedAt, new Set(), SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE,record=>observed.get(record.id)===fingerprint(record),scope.displayName,pageUrl);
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
        const result=ack!==null&&typeof ack==='object'&&'ok' in ack&&ack.ok===true&&'data' in ack?socialDomEventAckSchema.safeParse(ack.data):null;
        if (result?.success && result.data.receivedCount===events.length && result.data.failedCount===0 && pageUrl === window.location.href) {
          for (const event of events) observed.set(event.id,fingerprint(event));
          while(observed.size>1000){const first=observed.keys().next().value;if(first===undefined)break;observed.delete(first);}
          if(events.length===SOCIAL_DOM_MAX_EVENTS_PER_MESSAGE&&observed.size<1000) pendingScan=true;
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
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void scanVisiblePosts();
      }, DEBOUNCE_MS);
    };

    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const parsed = socialScanRequestedMessageSchema.safeParse(message);
      if (!parsed.success || sender.id !== browser.runtime.id || parsed.data.source !== 'facebook') {
        return false;
      }
      void scanVisiblePosts(new Set(parsed.data.containerIds));
      sendResponse({ok:true});return false;
    });

    const cleanup = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      pendingScan = false;
      observer?.disconnect();
      observer = null;
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('focus', scheduleScan);
      document.removeEventListener('visibilitychange', scheduleScan);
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
        attributes: true,
        attributeFilter: ['href','title','datetime','data-utime','aria-label','data-ad-preview','data-ad-comet-preview','data-virtualized'],
      });
      scheduleScan();
    }
    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('focus', scheduleScan);
    document.addEventListener('visibilitychange', scheduleScan);
    window.addEventListener('beforeunload', cleanup);
  },
});
