import type { CollectionMode } from '@/core/contracts';
import type {
  CheckpointRepository,
  DexieCollectionRunRepository,
  DexieSourceStateRepository,
  SourceStateEntity,
} from '@/persistence';
import { ConcurrencyManager } from '../concurrency';
import type { CollectionConfig, CollectionTrigger } from '../policies';
import type { SourceRegistry } from '../registry';
import type { CollectionScheduler } from '../scheduler';
import type { RunSourceJobResult, SourceWorker } from '../workers';

export interface CollectionOrchestratorDependencies {
  readonly registry: SourceRegistry;
  readonly worker: SourceWorker;
  readonly concurrency: ConcurrencyManager;
  readonly scheduler: CollectionScheduler;
  readonly checkpointRepository: CheckpointRepository;
  readonly sourceStateRepository: DexieSourceStateRepository;
  readonly runRepository: DexieCollectionRunRepository;
  readonly config: CollectionConfig;
  readonly defaultScopeId: string;
  readonly now?: () => number;
  readonly dispatchAdditional?: (options: DispatchOptions) => Promise<void>;
}

export interface DispatchOptions {
  readonly trigger: CollectionTrigger;
  readonly sourceIds?: readonly string[];
  readonly forceImmediate?: boolean;
  readonly ignoreDueCheck?: boolean;
}

export interface DispatchResult {
  readonly results: readonly RunSourceJobResult[];
  readonly recoveredRuns: number;
  readonly nextScheduledAt: string | null;
}

export class CollectionOrchestrator {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly now: () => number;

  constructor(private readonly deps: CollectionOrchestratorDependencies) {
    this.now = deps.now ?? (() => Date.now());
  }

  getActiveJobCount(): number {
    return this.activeControllers.size;
  }

  cancelAll(): number {
    const queuedCancelled = this.deps.concurrency.cancelPending();
    for (const controller of this.activeControllers.values()) {
      controller.abort(new DOMException('Collection stopped.', 'AbortError'));
    }
    return queuedCancelled + this.activeControllers.size;
  }

  async ensureRegisteredSourceStates(): Promise<readonly SourceStateEntity[]> {
    const nowIso = new Date(this.now()).toISOString();
    const adapters = this.deps.registry.list();
    const states: SourceStateEntity[] = [];
    for (const adapter of adapters) {
      states.push(
        await this.deps.sourceStateRepository.ensure(
          adapter.id,
          this.deps.defaultScopeId,
          nowIso,
          true,
        ),
      );
    }
    return states;
  }

  async recoverInterruptedRuns(): Promise<number> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const runningRuns = await this.deps.runRepository.findRunning();
    let recovered = 0;

    for (const run of runningRuns) {
      const state = await this.deps.sourceStateRepository.get(
        run.sourceId,
        run.scopeId,
      );
      const leaseExpired =
        !state ||
        state.leaseOwnerId === null ||
        (state.leaseExpiresAt !== null &&
          Date.parse(state.leaseExpiresAt) <= nowMs);

      if (leaseExpired && !this.activeControllers.has(`${run.sourceId}:${run.scopeId}`)) {
        await this.deps.runRepository.save({
          ...run,
          status: 'interrupted',
          completedAt: nowIso,
        });
        if (state && state.leaseOwnerId === run.runId) {
          await this.deps.sourceStateRepository.releaseLease(
            run.sourceId,
            run.scopeId,
            run.runId,
            run.leaseGeneration,
            {
              status: 'idle',
              nextRunAt: nowIso,
              catchUpIncomplete: true,
            },
            nowIso,
          );
        }
        recovered += 1;
      }
    }

    return recovered;
  }

  private async determineMode(
    state: SourceStateEntity,
    trigger: CollectionTrigger,
  ): Promise<CollectionMode> {
    const checkpoint = await this.deps.checkpointRepository.get(
      state.sourceId,
      state.scopeId,
    );
    if (!checkpoint) {
      return 'initial';
    }
    if (
      state.catchUpIncomplete ||
      trigger === 'browser_startup' ||
      trigger === 'recovery' ||
      trigger === 'user_resume'
    ) {
      return 'catch-up';
    }
    return 'incremental';
  }

  async dispatch(
    options: DispatchOptions,
    reconcileScheduler: boolean,
  ): Promise<DispatchResult> {
    const recoveredRuns = await this.recoverInterruptedRuns();
    const allStates = await this.ensureRegisteredSourceStates();

    const filteredBySource = options.sourceIds
      ? allStates.filter((state) => options.sourceIds?.includes(state.sourceId))
      : allStates;

    const currentNow = this.now();
    const eligible = filteredBySource.filter((state) => {
      if (!state.enabled) {
        return false;
      }
      if (this.deps.registry.has(state.sourceId)) {
        const capabilities = this.deps.registry.getCapabilities(state.sourceId);
        if (
          capabilities.access &&
          (capabilities.access.accessStatus === 'unsupported' ||
            capabilities.access.accessStatus === 'permission_required' ||
            !capabilities.access.backgroundCollection)
        ) {
          return false;
        }
      }
      if (state.cooldownUntil && Date.parse(state.cooldownUntil) > currentNow) {
        return false;
      }
      if (options.forceImmediate || options.ignoreDueCheck) {
        return true;
      }
      if (!state.nextRunAt) {
        return true;
      }
      return Date.parse(state.nextRunAt) <= currentNow;
    });

    const jobPromises: Promise<RunSourceJobResult>[] = [];

    for (const state of eligible) {
      const key = `${state.sourceId}:${state.scopeId}`;
      if (this.activeControllers.has(key)) {
        continue;
      }
      const mode = await this.determineMode(state, options.trigger);
      const controller = new AbortController();
      this.activeControllers.set(key, controller);

      const jobPromise = this.deps.concurrency
        .schedule(state.sourceId, () =>
          this.deps.worker.execute({
            sourceId: state.sourceId,
            scopeId: state.scopeId,
            mode,
            trigger: options.trigger,
            signal: controller.signal,
          }),
        )
        .finally(() => {
          this.activeControllers.delete(key);
        });

      jobPromises.push(jobPromise);
    }

    const settled = await Promise.allSettled(jobPromises);
    const results: RunSourceJobResult[] = [];
    for (const item of settled) {
      if (item.status === 'fulfilled') {
        results.push(item.value);
      }
    }

    if (reconcileScheduler) await this.deps.dispatchAdditional?.(options);
    const nextScheduledAt = await this.deps.scheduler.reconcile(
      reconcileScheduler,
    );

    return {
      results,
      recoveredRuns,
      nextScheduledAt,
    };
  }
}
