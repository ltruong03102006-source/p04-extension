import { browser } from 'wxt/browser';
import { z } from 'zod';

export const recordsChangedSchema = z.object({ type: z.literal('dashboard.records_changed') }).strict();

export const notifyRecordsChanged = (): void => {
  void browser.runtime.sendMessage({type:'dashboard.records_changed'}).catch(() => undefined);
};

const localListeners = new Set<() => void>();

export const requestDashboardRefresh = (): void => {
  for (const listener of localListeners) listener();
};

export const subscribeDashboardRefresh = (refresh: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      refresh();
    }, 500);
  };
  const handleMessage = (message: unknown, sender: {id?:string|undefined;tab?:unknown}): false => {
    if (sender.id === browser.runtime.id && sender.tab === undefined && recordsChangedSchema.safeParse(message).success) schedule();
    return false;
  };
  const onVisible = (): void => {
    if (document.visibilityState === 'visible') schedule();
  };
  browser.runtime.onMessage.addListener(handleMessage);
  localListeners.add(schedule);
  window.addEventListener('focus', schedule);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    if (timer !== null) clearTimeout(timer);
    browser.runtime.onMessage.removeListener(handleMessage);
    localListeners.delete(schedule);
    window.removeEventListener('focus', schedule);
    document.removeEventListener('visibilitychange', onVisible);
  };
};
