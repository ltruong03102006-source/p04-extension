import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { SourceRegistry } from '@/collectors/registry';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';

export default defineBackground(() => {
  const registry = new SourceRegistry();
  registry.register(new MockSourceAdapter());

  const routeMessage = createMessageRouter({
    registry,
    extensionId: browser.runtime.id,
  });

  browser.runtime.onInstalled.addListener(() => {
    return;
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void routeMessage(message, {
      id: sender.id,
      url: sender.url,
      tab: sender.tab ? { id: sender.tab.id } : undefined,
    }).then((response) => {
      sendResponse(response);
    });
    return true;
  });
});
