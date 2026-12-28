import type { SourceStateEntity } from '@/persistence';

export interface AlarmScheduler {
  scheduleAt(whenMs: number): Promise<void>;
  clear(): Promise<void>;
}

export interface CollectionSchedulerDeps {
  readonly alarmScheduler: AlarmScheduler;
  readonly listStates: () => Promise<readonly SourceStateEntity[]>;
  readonly defaultPollingIntervalMs: number;
  readonly now?: () => number;
}

export class CollectionScheduler {
  private readonly now: () => number;

  constructor(private readonly deps: CollectionSchedulerDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  async reconcile(enabled: boolean): Promise<string | null> {
    if (!enabled) {
      await this.deps.alarmScheduler.clear();
      return null;
    }

    const states = await this.deps.listStates();
    const eligible = states.filter((state) => state.enabled);
    if (eligible.length === 0) {
      await this.deps.alarmScheduler.clear();
      return null;
    }

    const currentNow = this.now();
    let earliestMs: number | null = null;

    for (const state of eligible) {
      const nextRunMs = state.nextRunAt
        ? Date.parse(state.nextRunAt)
        : currentNow + this.deps.defaultPollingIntervalMs;
      const cooldownMs = state.cooldownUntil
        ? Date.parse(state.cooldownUntil)
        : 0;
      const effectiveMs = Math.max(nextRunMs, cooldownMs);
      if (earliestMs === null || effectiveMs < earliestMs) {
        earliestMs = effectiveMs;
      }
    }

    if (earliestMs === null) {
      await this.deps.alarmScheduler.clear();
      return null;
    }

    const scheduledMs = Math.max(currentNow + 1_000, earliestMs);
    await this.deps.alarmScheduler.scheduleAt(scheduledMs);
    return new Date(scheduledMs).toISOString();
  }

  async listDue(
    states?: readonly SourceStateEntity[],
  ): Promise<readonly SourceStateEntity[]> {
    const all = states ?? (await this.deps.listStates());
    const currentNow = this.now();
    return all.filter((state) => {
      if (!state.enabled) {
        return false;
      }
      if (state.cooldownUntil && Date.parse(state.cooldownUntil) > currentNow) {
        return false;
      }
      if (!state.nextRunAt) {
        return true;
      }
      return Date.parse(state.nextRunAt) <= currentNow;
    });
  }

  async clear(): Promise<void> {
    await this.deps.alarmScheduler.clear();
  }
}
