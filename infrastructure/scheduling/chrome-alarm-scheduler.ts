import { browser } from 'wxt/browser';
import type { AlarmScheduler } from '@/collectors/scheduler';

export const COLLECTION_ALARM_NAME = 'fdc-collection-tick';

export class ChromeAlarmScheduler implements AlarmScheduler {
  constructor(private readonly alarmName: string = COLLECTION_ALARM_NAME) {}

  async scheduleAt(whenMs: number): Promise<void> {
    await browser.alarms.clear(this.alarmName);
    await browser.alarms.create(this.alarmName, {
      when: Math.max(Date.now() + 1_000, whenMs),
    });
  }

  async clear(): Promise<void> {
    await browser.alarms.clear(this.alarmName);
  }
}
