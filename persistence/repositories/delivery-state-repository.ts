import type { StructuredError } from '@/core/errors';
import type { FinancialCollectorDatabase } from '../database/database';
import type {
  DeliveryStateEntity,
  DeliveryStateStatusEntity,
} from '../entities/entities';

export interface SinkDeliveryCounts {
  readonly pending: number;
  readonly processing: number;
  readonly delivered: number;
  readonly failed: number;
}

export class DexieDeliveryStateRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async get(
    eventId: string,
    sinkId: string,
  ): Promise<DeliveryStateEntity | null> {
    const entity = await this.db.deliveries.get([eventId, sinkId]);
    return entity ?? null;
  }

  async listBySink(sinkId: string): Promise<readonly DeliveryStateEntity[]> {
    return this.db.deliveries.where('sinkId').equals(sinkId).toArray();
  }

  async listByBatchId(
    batchId: string,
  ): Promise<readonly DeliveryStateEntity[]> {
    return this.db.deliveries.where('batchId').equals(batchId).toArray();
  }

  async claimEvents(input: {
    readonly eventIds: readonly string[];
    readonly sinkId: string;
    readonly batchId: string;
    readonly ownerId: string;
    readonly nowIso: string;
    readonly leaseDurationMs: number;
  }): Promise<readonly string[]> {
    const nowMs = Date.parse(input.nowIso);
    const leaseExpiresAt = new Date(
      nowMs + input.leaseDurationMs,
    ).toISOString();

    return this.db.transaction('rw', this.db.deliveries, async () => {
      const claimed: string[] = [];
      for (const eventId of input.eventIds) {
        const existing = await this.db.deliveries.get([eventId, input.sinkId]);
        if (existing) {
          if (existing.status === 'delivered') {
            continue;
          }
          if (
            existing.status === 'processing' &&
            existing.leaseExpiresAt !== null &&
            Date.parse(existing.leaseExpiresAt) > nowMs
          ) {
            continue;
          }
        }
        const next: DeliveryStateEntity = {
          eventId,
          sinkId: input.sinkId,
          status: 'processing',
          batchId: input.batchId,
          attempt: (existing?.attempt ?? 0) + 1,
          nextRetryAt: null,
          leaseOwnerId: input.ownerId,
          leaseExpiresAt,
          lastError: existing?.lastError ?? null,
          updatedAt: input.nowIso,
        };
        await this.db.deliveries.put(next);
        claimed.push(eventId);
      }
      return claimed;
    });
  }

  async markStatus(input: {
    readonly eventIds: readonly string[];
    readonly sinkId: string;
    readonly status: DeliveryStateStatusEntity;
    readonly batchId: string | null;
    readonly nowIso: string;
    readonly nextRetryAt?: string | null;
    readonly lastError?: StructuredError | null;
  }): Promise<void> {
    await this.db.transaction('rw', this.db.deliveries, async () => {
      for (const eventId of input.eventIds) {
        const existing = await this.db.deliveries.get([eventId, input.sinkId]);
        if (input.batchId !== null && existing && existing.batchId !== input.batchId) continue;
        const next: DeliveryStateEntity = {
          eventId,
          sinkId: input.sinkId,
          status: input.status,
          batchId: input.batchId ?? existing?.batchId ?? null,
          attempt: existing?.attempt ?? 1,
          nextRetryAt: input.nextRetryAt ?? null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          lastError:
            input.lastError !== undefined
              ? input.lastError
              : input.status === 'delivered'
                ? null
                : (existing?.lastError ?? null),
          updatedAt: input.nowIso,
        };
        await this.db.deliveries.put(next);
      }
    });
  }

  async recoverInterrupted(
    sinkId: string,
    nowIso: string,
  ): Promise<number> {
    const nowMs = Date.parse(nowIso);
    return this.db.transaction('rw', this.db.deliveries, async () => {
      const rows = await this.db.deliveries
        .where('sinkId')
        .equals(sinkId)
        .toArray();
      let recovered = 0;
      for (const row of rows) {
        if (
          row.status === 'processing' &&
          (row.leaseExpiresAt === null ||
            Date.parse(row.leaseExpiresAt) <= nowMs)
        ) {
          await this.db.deliveries.put({
            ...row,
            status: 'pending',
            leaseOwnerId: null,
            leaseExpiresAt: null,
            updatedAt: nowIso,
          });
          recovered += 1;
        }
      }
      return recovered;
    });
  }

  async getCounts(
    sinkId: string,
    totalOutboxEvents: number,
    eligibleEventIds?: ReadonlySet<string>,
  ): Promise<SinkDeliveryCounts> {
    const rows = (await this.listBySink(sinkId)).filter((row) => !eligibleEventIds || eligibleEventIds.has(row.eventId));
    let processing = 0;
    let delivered = 0;
    let failed = 0;
    let tracked = 0;

    for (const row of rows) {
      tracked += 1;
      if (row.status === 'processing') {
        processing += 1;
      } else if (row.status === 'delivered') {
        delivered += 1;
      } else if (row.status === 'failed') {
        failed += 1;
      }
    }

    const explicitPending = rows.filter((r) => r.status === 'pending').length;
    const untracked = Math.max(0, totalOutboxEvents - tracked);

    return {
      pending: explicitPending + untracked,
      processing,
      delivered,
      failed,
    };
  }
}
