import type { FinancialCollectorDatabase } from '../database/database';
import type { SourceStateEntity } from '../entities/entities';

export interface AcquireLeaseInput {
  readonly sourceId: string;
  readonly scopeId: string;
  readonly ownerId: string;
  readonly nowIso: string;
  readonly leaseDurationMs: number;
  readonly defaultEnabled?: boolean;
}

export interface AcquireLeaseResult {
  readonly acquired: boolean;
  readonly state: SourceStateEntity;
}

export class DexieSourceStateRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async get(
    sourceId: string,
    scopeId: string,
  ): Promise<SourceStateEntity | null> {
    const entity = await this.db.sourceStates.get([sourceId, scopeId]);
    return entity ?? null;
  }

  async list(): Promise<readonly SourceStateEntity[]> {
    return this.db.sourceStates.toArray();
  }

  async ensure(
    sourceId: string,
    scopeId: string,
    nowIso: string,
    defaultEnabled = true,
  ): Promise<SourceStateEntity> {
    return this.db.transaction('rw', this.db.sourceStates, async () => {
      const existing = await this.db.sourceStates.get([sourceId, scopeId]);
      if (existing) {
        return existing;
      }
      const created: SourceStateEntity = {
        sourceId,
        scopeId,
        enabled: defaultEnabled,
        status: defaultEnabled ? 'idle' : 'disabled',
        nextRunAt: nowIso,
        cooldownUntil: null,
        lastRunAt: null,
        lastSuccessfulRunAt: null,
        retryAttempt: 0,
        consecutiveFailures: 0,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        leaseGeneration: 0,
        continuationCursor: null,
        catchUpIncomplete: false,
        lastError: null,
        updatedAt: nowIso,
      };
      await this.db.sourceStates.put(created);
      return created;
    });
  }

  async save(state: SourceStateEntity): Promise<void> {
    await this.db.sourceStates.put(state);
  }

  async updateIfOwner(
    sourceId: string,
    scopeId: string,
    ownerId: string,
    generation: number,
    updater: (current: SourceStateEntity) => SourceStateEntity,
  ): Promise<boolean> {
    return this.db.transaction('rw', this.db.sourceStates, async () => {
      const current = await this.db.sourceStates.get([sourceId, scopeId]);
      if (
        !current ||
        current.leaseOwnerId !== ownerId ||
        current.leaseGeneration !== generation
      ) {
        return false;
      }
      await this.db.sourceStates.put(updater(current));
      return true;
    });
  }

  async acquireLease(input: AcquireLeaseInput): Promise<AcquireLeaseResult> {
    const nowMs = Date.parse(input.nowIso);
    const expiresAtIso = new Date(nowMs + input.leaseDurationMs).toISOString();

    return this.db.transaction('rw', this.db.sourceStates, async () => {
      const existing = await this.db.sourceStates.get([
        input.sourceId,
        input.scopeId,
      ]);

      if (existing && existing.leaseOwnerId !== null) {
        const expiresMs = existing.leaseExpiresAt
          ? Date.parse(existing.leaseExpiresAt)
          : 0;
        if (expiresMs > nowMs) {
          return {
            acquired: false,
            state: existing,
          };
        }
      }

      const nextGeneration = (existing?.leaseGeneration ?? 0) + 1;
      const next: SourceStateEntity = existing
        ? {
            ...existing,
            status: 'collecting',
            leaseOwnerId: input.ownerId,
            leaseExpiresAt: expiresAtIso,
            leaseGeneration: nextGeneration,
            lastRunAt: input.nowIso,
            updatedAt: input.nowIso,
          }
        : {
            sourceId: input.sourceId,
            scopeId: input.scopeId,
            enabled: input.defaultEnabled ?? true,
            status: 'collecting',
            nextRunAt: input.nowIso,
            cooldownUntil: null,
            lastRunAt: input.nowIso,
            lastSuccessfulRunAt: null,
            retryAttempt: 0,
            consecutiveFailures: 0,
            leaseOwnerId: input.ownerId,
            leaseExpiresAt: expiresAtIso,
            leaseGeneration: nextGeneration,
            continuationCursor: null,
            catchUpIncomplete: false,
            lastError: null,
            updatedAt: input.nowIso,
          };

      await this.db.sourceStates.put(next);
      return {
        acquired: true,
        state: next,
      };
    });
  }

  async releaseLease(
    sourceId: string,
    scopeId: string,
    ownerId: string,
    generation: number,
    patch?: Partial<
      Pick<
        SourceStateEntity,
        | 'status'
        | 'nextRunAt'
        | 'cooldownUntil'
        | 'lastSuccessfulRunAt'
        | 'retryAttempt'
        | 'consecutiveFailures'
        | 'continuationCursor'
        | 'catchUpIncomplete'
        | 'lastError'
      >
    >,
    nowIso: string = new Date().toISOString(),
  ): Promise<boolean> {
    return this.updateIfOwner(
      sourceId,
      scopeId,
      ownerId,
      generation,
      (current) => ({
        ...current,
        ...patch,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      }),
    );
  }
}
