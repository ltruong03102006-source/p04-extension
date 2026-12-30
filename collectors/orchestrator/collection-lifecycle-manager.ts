import type { CollectionStatus } from '@/core/contracts';
import type {
  CollectionRunEntity,
  DexieCollectionRunRepository,
  DexieSourceStateRepository,
  SettingsRepository,
} from '@/persistence';
import {
  COLLECTION_DESIRED_STATE_KEY,
  collectionRunMetricsSchema,
  desiredCollectionStateSchema,
  type CollectionRunSummary,
  type DesiredCollectionState,
  type SourceStateSnapshot,
} from '../policies';
import type { CollectionScheduler } from '../scheduler';
import type { RunSourceJobResult } from '../workers';
import type { CollectionOrchestrator } from './collection-orchestrator';

export interface LifecycleManagerDependencies {
  readonly orchestrator: CollectionOrchestrator;
  readonly scheduler: CollectionScheduler;
  readonly settingsRepository: SettingsRepository;
  readonly sourceStateRepository: DexieSourceStateRepository;
  readonly runRepository: DexieCollectionRunRepository;
  readonly defaultScopeId: string;
  readonly now?: () => number;
  readonly additionalNextRunAt?: () => Promise<number | null>;
  readonly updateAdditionalSourceEnabled?: (sourceId: string, enabled: boolean) => Promise<boolean>;
}

export interface EngineStatusSnapshot {
  readonly desiredState: DesiredCollectionState;
  readonly runtimeStatus: CollectionStatus;
  readonly activeJobCount: number;
  readonly nextScheduledAt: string | null;
  readonly sources: readonly SourceStateSnapshot[];
}

export interface LifecycleActionResult {
  readonly status: EngineStatusSnapshot;
  readonly results: readonly RunSourceJobResult[];
}

const mapRunToSummary = (run: CollectionRunEntity): CollectionRunSummary => ({
  runId: run.runId,
  sourceId: run.sourceId,
  scopeId: run.scopeId,
  mode: run.mode,
  trigger: run.trigger,
  status: run.status,
  attempt: run.attempt,
  startedAt: run.startedAt,
  completedAt: run.completedAt,
  metrics: collectionRunMetricsSchema.parse(run.metrics),
  error: run.error,
});

export class CollectionLifecycleManager {
  private readonly now: () => number;
  private startPromise: Promise<LifecycleActionResult> | null = null;

  constructor(private readonly deps: LifecycleManagerDependencies) {
    this.now = deps.now ?? (() => Date.now());
  }

  private async getDesiredState(): Promise<DesiredCollectionState> {
    return this.deps.settingsRepository.getOrDefault(
      COLLECTION_DESIRED_STATE_KEY,
      desiredCollectionStateSchema,
      'running',
    );
  }

  private async setDesiredState(state: DesiredCollectionState): Promise<void> {
    await this.deps.settingsRepository.set(COLLECTION_DESIRED_STATE_KEY, state);
  }

  async getStatus(): Promise<EngineStatusSnapshot> {
    const [desiredState, states] = await Promise.all([
      this.getDesiredState(),
      this.deps.orchestrator.ensureRegisteredSourceStates(),
    ]);
    const activeJobCount = this.deps.orchestrator.getActiveJobCount();

    const runtimeStatus: CollectionStatus =
      activeJobCount > 0
        ? 'running'
        : desiredState === 'paused'
          ? 'paused'
          : 'idle';

    let earliestMs: number | null = null;
    if (desiredState === 'running') {
      earliestMs = await this.deps.additionalNextRunAt?.() ?? null;
      for (const state of states) {
        if (!state.enabled || !state.nextRunAt) {
          continue;
        }
        const nextMs = Date.parse(state.nextRunAt);
        const coolMs = state.cooldownUntil ? Date.parse(state.cooldownUntil) : 0;
        const effective = Math.max(nextMs, coolMs);
        if (earliestMs === null || effective < earliestMs) {
          earliestMs = effective;
        }
      }
    }

    return {
      desiredState,
      runtimeStatus,
      activeJobCount,
      nextScheduledAt:
        earliestMs !== null ? new Date(earliestMs).toISOString() : null,
      sources: states.map((state) => ({
        sourceId: state.sourceId,
        scopeId: state.scopeId,
        enabled: state.enabled,
        status: state.status,
        nextRunAt: state.nextRunAt,
        cooldownUntil: state.cooldownUntil,
        lastRunAt: state.lastRunAt,
        lastSuccessfulRunAt: state.lastSuccessfulRunAt,
        retryAttempt: state.retryAttempt,
        consecutiveFailures: state.consecutiveFailures,
        catchUpIncomplete: state.catchUpIncomplete,
        lastError: state.lastError,
      })),
    };
  }

  async listRecentRuns(limit = 20): Promise<readonly CollectionRunSummary[]> {
    const rows = await this.deps.runRepository.listRecent(limit);
    return rows.map(mapRunToSummary);
  }

  async start(): Promise<LifecycleActionResult> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = (async () => {
      try {
        await this.setDesiredState('running');
        const dispatchResult = await this.deps.orchestrator.dispatch(
          {
            trigger: 'user_start',
            forceImmediate: true,
          },
          true,
        );
        return {
          status: await this.getStatus(),
          results: dispatchResult.results,
        };
      } finally {
        this.startPromise = null;
      }
    })();
    return this.startPromise;
  }

  async stop(): Promise<LifecycleActionResult> {
    await this.setDesiredState('stopped');
    this.deps.orchestrator.cancelAll();
    await this.deps.scheduler.clear();
    return {
      status: await this.getStatus(),
      results: [],
    };
  }

  async pause(): Promise<LifecycleActionResult> {
    await this.setDesiredState('paused');
    this.deps.orchestrator.cancelAll();
    await this.deps.scheduler.clear();
    return {
      status: await this.getStatus(),
      results: [],
    };
  }

  async resume(): Promise<LifecycleActionResult> {
    await this.setDesiredState('running');
    const dispatchResult = await this.deps.orchestrator.dispatch(
      {
        trigger: 'user_resume',
        forceImmediate: true,
      },
      true,
    );
    return {
      status: await this.getStatus(),
      results: dispatchResult.results,
    };
  }

  async runNow(sourceId?: string): Promise<LifecycleActionResult> {
    const desiredState = await this.getDesiredState();
    const dispatchResult = await this.deps.orchestrator.dispatch(
      {
        trigger: 'manual_run',
        ...(sourceId !== undefined ? { sourceIds: [sourceId] } : {}),
        ignoreDueCheck: true,
      },
      desiredState === 'running',
    );
    return {
      status: await this.getStatus(),
      results: dispatchResult.results,
    };
  }

  async handleAlarm(): Promise<LifecycleActionResult> {
    const desiredState = await this.getDesiredState();
    if (desiredState !== 'running') {
      await this.deps.scheduler.clear();
      return {
        status: await this.getStatus(),
        results: [],
      };
    }
    const dispatchResult = await this.deps.orchestrator.dispatch(
      {
        trigger: 'scheduled_alarm',
      },
      true,
    );
    return {
      status: await this.getStatus(),
      results: dispatchResult.results,
    };
  }

  async handleStartup(): Promise<LifecycleActionResult> {
    const desiredState = await this.getDesiredState();
    if (desiredState !== 'running') {
      await this.deps.scheduler.clear();
      return {
        status: await this.getStatus(),
        results: [],
      };
    }
    const dispatchResult = await this.deps.orchestrator.dispatch(
      {
        trigger: 'browser_startup',
      },
      true,
    );
    return {
      status: await this.getStatus(),
      results: dispatchResult.results,
    };
  }

  async setSourceEnabled(
    sourceId: string,
    enabled: boolean,
  ): Promise<EngineStatusSnapshot> {
    if (await this.deps.updateAdditionalSourceEnabled?.(sourceId, enabled)) return this.getStatus();
    const nowIso = new Date(this.now()).toISOString();
    const current = await this.deps.sourceStateRepository.ensure(
      sourceId,
      this.deps.defaultScopeId,
      nowIso,
      enabled,
    );
    await this.deps.sourceStateRepository.save({
      ...current,
      enabled,
      status: enabled ? 'idle' : 'disabled',
      nextRunAt: enabled ? nowIso : current.nextRunAt,
      updatedAt: nowIso,
    });
    const desiredState = await this.getDesiredState();
    await this.deps.scheduler.reconcile(desiredState === 'running');
    return this.getStatus();
  }
}
