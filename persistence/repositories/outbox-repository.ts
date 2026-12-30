import type { ContentType } from '@/core/contracts';
import {
  createCollectionEvent,
  type CollectionEvent,
} from '@/core/events';
import type { FinancialCollectorDatabase } from '../database/database';
import type { OutboxEventEntity } from '../entities/entities';

export interface OutboxQueryFilter {
  readonly sourceId?: string;
  readonly contentType?: ContentType;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly offset?: number;
  readonly limit?: number;
}

export const toCollectionEvent = (
  entity: OutboxEventEntity,
): CollectionEvent => ({
  eventId: entity.eventId,
  schemaVersion: entity.schemaVersion,
  eventType: entity.eventType,
  recordId: entity.recordId,
  recordVersion: entity.recordVersion,
  occurredAt: entity.occurredAt,
  payload: entity.payload,
});

export class DexieOutboxRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async getByEventId(eventId: string): Promise<OutboxEventEntity | null> {
    const entity = await this.db.outbox.get(eventId);
    return entity ?? null;
  }

  async count(): Promise<number> {
    return this.db.outbox.count();
  }

  async list(
    filter: OutboxQueryFilter = {},
    eligible: (event: OutboxEventEntity) => boolean = () => true,
  ): Promise<readonly OutboxEventEntity[]> {
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(1000, Math.max(1, filter.limit ?? 100));

    let rows =
      filter.sourceId !== undefined
        ? await this.db.outbox
            .where('sourceId')
            .equals(filter.sourceId)
            .toArray()
        : await this.db.outbox.orderBy('occurredAt').toArray();

    rows = rows.filter((row) => {
      if (
        filter.contentType !== undefined &&
        row.contentType !== filter.contentType
      ) {
        return false;
      }
      if (
        filter.fromDate !== undefined &&
        Date.parse(row.occurredAt) < Date.parse(filter.fromDate)
      ) {
        return false;
      }
      if (
        filter.toDate !== undefined &&
        Date.parse(row.occurredAt) > Date.parse(filter.toDate)
      ) {
        return false;
      }
      return eligible(row);
    });

    rows.sort((left, right) => {
      const timeDiff = Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
      if (timeDiff !== 0) {
        return timeDiff;
      }
      return left.eventId < right.eventId
        ? -1
        : left.eventId > right.eventId
          ? 1
          : 0;
    });

    return rows.slice(offset, offset + limit);
  }

  async eligibleEventIds(eligible: (event: OutboxEventEntity) => boolean): Promise<readonly string[]> {
    return this.db.outbox.filter(eligible).primaryKeys();
  }

  async backfillFromVersions(batchSize = 100): Promise<{
    readonly scanned: number;
    readonly created: number;
    readonly skipped: number;
  }> {
    let offset = 0;
    let scanned = 0;
    let created = 0;
    let skipped = 0;
    const bounded = Math.min(500, Math.max(1, batchSize));

    while (true) {
      const versions = await this.db.recordVersions
        .orderBy('recordedAt')
        .offset(offset)
        .limit(bounded)
        .toArray();
      if (versions.length === 0) {
        break;
      }
      scanned += versions.length;

      await this.db.transaction(
        'rw',
        [this.db.outbox],
        async () => {
          for (const ver of versions) {
            const event = createCollectionEvent({
              eventType: ver.version === 1 ? 'record.created' : 'record.updated',
              recordId: ver.recordId,
              recordVersion: ver.version,
              occurredAt: ver.recordedAt,
              payload: ver.snapshot,
            });
            const existing = await this.db.outbox.get(event.eventId);
            if (existing) {
              skipped += 1;
              continue;
            }
            const entity: OutboxEventEntity = {
              eventId: event.eventId,
              schemaVersion: event.schemaVersion,
              eventType: event.eventType,
              recordId: event.recordId,
              recordVersion: event.recordVersion,
              sourceId: event.payload.sourceId,
              contentType: event.payload.type,
              occurredAt: event.occurredAt,
              payload: event.payload,
            };
            await this.db.outbox.add(entity);
            created += 1;
          }
        },
      );

      if (versions.length < bounded) {
        break;
      }
      offset += versions.length;
    }

    return { scanned, created, skipped };
  }
}
