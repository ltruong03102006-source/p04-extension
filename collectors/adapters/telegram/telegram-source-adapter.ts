import {
  CHECKPOINT_SCHEMA_VERSION,
  type AuthorizedSocialTarget,
  type CollectionCheckpoint,
  type SocialRecord,
} from '@/core/contracts';
import { createStructuredError } from '@/core/errors';
import {
  selectSocialCollectionMethod,
  type AuthorizedSocialTargetRegistry,
  type BoundedSocialEventIngestor,
  type SocialApiCollector,
  type SocialIngestionResult,
  type SocialSourceCapabilities,
} from '@/collectors/social';
import type { CheckpointRepository } from '@/persistence';
import {
  TELEGRAM_SOURCE_ID,
  type TelegramBotClient,
} from './telegram-bot-client';
import { normalizeTelegramUpdate } from './telegram-normalizer';

export const TELEGRAM_UPDATES_SCOPE_ID = 'bot-updates';

export interface TelegramPollResult {
  readonly fetchedUpdates: number;
  readonly skippedUpdates: number;
  readonly nextOffset: number | null;
  readonly checkpointCommitted: boolean;
  readonly ingestion: SocialIngestionResult;
}

export interface TelegramSourceAdapterOptions {
  readonly client: TelegramBotClient;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly ingestor: BoundedSocialEventIngestor;
  readonly checkpointRepository: CheckpointRepository;
  readonly maxUpdatesPerPoll?: number;
  readonly freshnessWindowMs?: number;
  readonly now?: () => number;
}

export class TelegramSourceAdapter implements SocialApiCollector {
  readonly capabilities: SocialSourceCapabilities = {
    source: TELEGRAM_SOURCE_ID,
    methods: ['official-api'],
    modes: ['polling'],
    recordTypes: ['post', 'message'],
    requiresUserAuth: true,
    requiresBrowserTabForDom: false,
  };

  private readonly maxUpdatesPerPoll: number;
  private readonly freshnessWindowMs: number | null;
  private readonly now: () => number;
  private inFlightPoll: Promise<TelegramPollResult> | null = null;

  constructor(private readonly options: TelegramSourceAdapterOptions) {
    this.maxUpdatesPerPoll = Math.min(
      25,
      Math.max(1, options.maxUpdatesPerPoll ?? 25),
    );
    this.freshnessWindowMs = options.freshnessWindowMs ?? null;
    this.now = options.now ?? (() => Date.now());
  }

  private isFresh(record: SocialRecord, nowMs: number): boolean {
    if (this.freshnessWindowMs === null || this.freshnessWindowMs <= 0) {
      return true;
    }
    const timestamp = record.updatedAt ?? record.publishedAt;
    if (!timestamp) {
      return true;
    }
    const parsedMs = Date.parse(timestamp);
    if (!Number.isFinite(parsedMs)) {
      return true;
    }
    return nowMs - parsedMs <= this.freshnessWindowMs;
  }

  async collectLatest(
    target: AuthorizedSocialTarget,
    signal: AbortSignal,
  ): Promise<readonly SocialRecord[]> {
    const methodSelection = selectSocialCollectionMethod(
      this.capabilities,
      target,
    );
    if (methodSelection.method !== 'official-api' || !this.options.targetRegistry.isAuthorizedForMethod('telegram', target.containerId, 'official-api')) {
      throw createStructuredError({
        code: 'TELEGRAM_TARGET_NOT_ELIGIBLE',
        category: 'PERMISSION_DENIED',
        message: `Telegram target "${target.containerId}" is not eligible (${methodSelection.reason}).`,
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }

    const checkpoint = await this.options.checkpointRepository.get(
      TELEGRAM_SOURCE_ID,
      TELEGRAM_UPDATES_SCOPE_ID,
    );
    const currentOffset = checkpoint?.cursor
      ? Number.parseInt(checkpoint.cursor, 10)
      : null;

    const updates = await this.options.client.getUpdates(
      {
        offset:
          currentOffset !== null && Number.isFinite(currentOffset)
            ? currentOffset
            : null,
        limit: this.maxUpdatesPerPoll,
        timeoutSeconds: 0,
      },
      signal,
    );

    const nowMs = this.now();
    const collectedAt = new Date(nowMs).toISOString();
    const results: SocialRecord[] = [];
    for (const update of updates) {
      const normalized = normalizeTelegramUpdate(update, collectedAt);
      if (
        normalized &&
        normalized.containerId === target.containerId &&
        this.isFresh(normalized, nowMs)
      ) {
        results.push(normalized);
      }
    }
    return results;
  }

  async pollUpdates(signal?: AbortSignal): Promise<TelegramPollResult> {
    if (this.inFlightPoll) {
      throw createStructuredError({
        code: 'TELEGRAM_CONCURRENT_POLL',
        category: 'SOURCE_UNAVAILABLE',
        message: 'A Telegram getUpdates poll is already in progress.',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: true,
      });
    }

    const task = this.executePoll(signal);
    this.inFlightPoll = task;
    try {
      return await task;
    } finally {
      this.inFlightPoll = null;
    }
  }

  private async executePoll(signal?: AbortSignal): Promise<TelegramPollResult> {
    const checkpoint = await this.options.checkpointRepository.get(
      TELEGRAM_SOURCE_ID,
      TELEGRAM_UPDATES_SCOPE_ID,
    );
    const parsedOffset = checkpoint?.cursor
      ? Number.parseInt(checkpoint.cursor, 10)
      : null;
    const offset =
      parsedOffset !== null && Number.isFinite(parsedOffset)
        ? parsedOffset
        : null;

    const updates = await this.options.client.getUpdates(
      {
        offset,
        limit: this.maxUpdatesPerPoll,
        timeoutSeconds: 0,
      },
      signal,
    );

    const nowMs = this.now();
    const collectedAt = new Date(nowMs).toISOString();
    const acceptedEvents: SocialRecord[] = [];
    let skippedUpdates = 0;
    let maxHandledUpdateId: number | null = null;

    for (const update of updates) {
      const normalized = normalizeTelegramUpdate(update, collectedAt);
      if (!normalized) {
        skippedUpdates += 1;
        maxHandledUpdateId =
          maxHandledUpdateId === null
            ? update.update_id
            : Math.max(maxHandledUpdateId, update.update_id);
        continue;
      }

      const authorized = this.options.targetRegistry.isAuthorizedForMethod(
        'telegram',
        normalized.containerId,
        'official-api',
      );
      if (!authorized) {
        skippedUpdates += 1;
        maxHandledUpdateId =
          maxHandledUpdateId === null
            ? update.update_id
            : Math.max(maxHandledUpdateId, update.update_id);
        continue;
      }
      if (!this.isFresh(normalized, nowMs)) {
        skippedUpdates += 1;
        maxHandledUpdateId =
          maxHandledUpdateId === null
            ? update.update_id
            : Math.max(maxHandledUpdateId, update.update_id);
        continue;
      }

      acceptedEvents.push(normalized);
      maxHandledUpdateId =
        maxHandledUpdateId === null
          ? update.update_id
          : Math.max(maxHandledUpdateId, update.update_id);
    }

    const ingestion =
      acceptedEvents.length > 0
        ? await this.options.ingestor.ingest(
            acceptedEvents,
            'telegram',
            'official-api',
            collectedAt,
            undefined,
            false,
          )
        : {
            receivedCount: 0,
            acceptedCount: 0,
            rejectedCount: 0,
            quarantinedCount: 0,
            duplicateCount: 0,
            insertedCount: 0,
            updatedCount: 0,
            unchangedCount: 0,
            failedCount: 0,
            errors: [],
          };

    const hasFailures =
      ingestion.failedCount > 0 ||
      ingestion.errors.some(
        (error) => error.category === 'PERMISSION_DENIED' || error.retryable,
      );
    let nextOffset: number | null = offset;
    let checkpointCommitted = false;

    if (!hasFailures && maxHandledUpdateId !== null) {
      nextOffset = maxHandledUpdateId + 1;
      const nextCheckpoint: CollectionCheckpoint = {
        schemaVersion: CHECKPOINT_SCHEMA_VERSION,
        sourceId: TELEGRAM_SOURCE_ID,
        scopeId: TELEGRAM_UPDATES_SCOPE_ID,
        cursor: String(nextOffset),
        highWatermark: checkpoint?.highWatermark ?? null,
        lastSeenExternalId: String(maxHandledUpdateId),
        lastSuccessfulCollectedAt: collectedAt,
      };
      await this.options.checkpointRepository.save(nextCheckpoint);
      checkpointCommitted = true;
    }

    return {
      fetchedUpdates: updates.length,
      skippedUpdates,
      nextOffset,
      checkpointCommitted,
      ingestion,
    };
  }
}
