import {
  authorizedSocialTargetSchema,
  buildSocialStableKey,
  socialRecordSchema,
  toFinancialRecordFromSocial,
  type AuthorizedSocialTarget,
  type SocialCollectionMethod,
  type SocialCollectionMode,
  type SocialRecord,
  type SocialRecordType,
  type SocialSourceId,
} from '@/core/contracts';
import {
  createStructuredError,
  type StructuredError,
} from '@/core/errors';
import type { RecordPersistencePort } from '@/persistence';

export interface SocialSourceCapabilities {
  readonly source: SocialSourceId;
  readonly methods: readonly SocialCollectionMethod[];
  readonly modes: readonly SocialCollectionMode[];
  readonly recordTypes: readonly SocialRecordType[];
  readonly requiresUserAuth: boolean;
  readonly requiresBrowserTabForDom: boolean;
}

export interface SocialApiCollector {
  readonly capabilities: SocialSourceCapabilities;
  collectLatest(
    target: AuthorizedSocialTarget,
    signal: AbortSignal,
  ): Promise<readonly SocialRecord[]>;
}

export interface SocialDomCollector {
  readonly capabilities: SocialSourceCapabilities;
  isSupportedUrl(url: string): boolean;
  collectVisible(
    target: AuthorizedSocialTarget,
  ): Promise<readonly SocialRecord[]>;
}

export interface SocialMethodSelectionResult {
  readonly method: SocialCollectionMethod | null;
  readonly reason: string;
}

export const selectSocialCollectionMethod = (
  capabilities: SocialSourceCapabilities,
  target: AuthorizedSocialTarget,
): SocialMethodSelectionResult => {
  if (!target.enabled) {
    return {
      method: null,
      reason: 'target_disabled',
    };
  }
  if (target.permissionStatus === 'access_restricted') {
    return {
      method: null,
      reason: 'access_restricted',
    };
  }
  if (target.permissionStatus === 'not_configured') {
    return {
      method: null,
      reason: 'not_configured',
    };
  }
  if (target.permissionStatus === 'authorization_required') {
    return {
      method: null,
      reason: 'authorization_required',
    };
  }

  if (
    target.preferredMethod === 'official-api' &&
    capabilities.methods.includes('official-api')
  ) {
    return { method: 'official-api', reason: 'preferred_official_api' };
  }
  if (
    target.preferredMethod === 'dom' &&
    capabilities.methods.includes('dom')
  ) {
    return { method: 'dom', reason: 'authorized_dom' };
  }
  if (capabilities.methods.includes('official-api')) {
    return { method: 'official-api', reason: 'fallback_to_official_api' };
  }
  return {
    method: null,
    reason: 'no_permitted_method',
  };
};

export class AuthorizedSocialTargetRegistry {
  private readonly targets = new Map<string, AuthorizedSocialTarget>();

  private key(source: SocialSourceId, containerId: string): string {
    return `${source}:${containerId.trim()}`;
  }

  register(rawTarget: AuthorizedSocialTarget): AuthorizedSocialTarget {
    const target = authorizedSocialTargetSchema.parse(rawTarget);
    this.targets.set(this.key(target.source, target.containerId), target);
    return target;
  }

  get(
    source: SocialSourceId,
    containerId: string,
  ): AuthorizedSocialTarget | null {
    return this.targets.get(this.key(source, containerId)) ?? null;
  }

  list(source?: SocialSourceId): readonly AuthorizedSocialTarget[] {
    const all = Array.from(this.targets.values());
    return source ? all.filter((target) => target.source === source) : all;
  }

  isAuthorizedForMethod(
    source: SocialSourceId,
    containerId: string,
    method: SocialCollectionMethod,
  ): boolean {
    const target = this.get(source, containerId);
    if (
      !target ||
      !target.enabled ||
      target.permissionStatus !== 'authorized'
    ) {
      return false;
    }
    return target.preferredMethod === method;
  }
}

export interface SocialIngestionResult {
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly errors: readonly StructuredError[];
}

export interface BoundedSocialEventIngestorOptions {
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly persistence: RecordPersistencePort;
  readonly maxBatchSize?: number;
}

export class BoundedSocialEventIngestor {
  private readonly maxBatchSize: number;

  constructor(private readonly options: BoundedSocialEventIngestorOptions) {
    this.maxBatchSize = Math.max(1, Math.min(100, options.maxBatchSize ?? 25));
  }

  async ingest(
    rawEvents: readonly unknown[],
    source: SocialSourceId,
    method: SocialCollectionMethod,
    collectedAt: string,
  ): Promise<SocialIngestionResult> {
    if (rawEvents.length > this.maxBatchSize) {
      return {
        acceptedCount: 0,
        rejectedCount: rawEvents.length,
        duplicateCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        errors: [
          createStructuredError({
            code: 'SOCIAL_BATCH_LIMIT_EXCEEDED',
            category: 'VALIDATION_ERROR',
            message: `Event batch size ${rawEvents.length} exceeds limit ${this.maxBatchSize}.`,
            sourceId: source,
            retryable: false,
          }),
        ],
      };
    }

    const errors: StructuredError[] = [];
    const seenKeys = new Set<string>();
    let rejectedCount = 0;
    let duplicateCount = 0;
    let acceptedCount = 0;
    let insertedCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;

    for (const raw of rawEvents) {
      const parsed = socialRecordSchema.safeParse(raw);
      if (!parsed.success) {
        rejectedCount += 1;
        errors.push(
          createStructuredError({
            code: 'INVALID_SOCIAL_EVENT',
            category: 'VALIDATION_ERROR',
            message: 'Social event payload failed schema validation.',
            sourceId: source,
            retryable: false,
          }),
        );
        continue;
      }

      const event = parsed.data;
      if (event.source !== source || event.collectionMethod !== method) {
        rejectedCount += 1;
        errors.push(
          createStructuredError({
            code: 'SOCIAL_EVENT_SOURCE_MISMATCH',
            category: 'PERMISSION_DENIED',
            message: 'Social event source or collection method mismatch.',
            sourceId: source,
            retryable: false,
          }),
        );
        continue;
      }

      if (
        !this.options.targetRegistry.isAuthorizedForMethod(
          event.source,
          event.containerId,
          method,
        )
      ) {
        rejectedCount += 1;
        errors.push(
          createStructuredError({
            code: 'SOCIAL_TARGET_NOT_AUTHORIZED',
            category: 'PERMISSION_DENIED',
            message: `Target "${event.containerId}" is not authorized for ${method}.`,
            sourceId: source,
            retryable: false,
          }),
        );
        continue;
      }

      const stableKey = buildSocialStableKey(event);
      if (seenKeys.has(stableKey)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(stableKey);

      const financialRecord = toFinancialRecordFromSocial(event);
      const outcome = await this.options.persistence.persist({
        sourceId: financialRecord.sourceId,
        type: financialRecord.type,
        identityScope: event.containerId,
        externalId: event.externalId,
        sourceStableKey: event.externalId === null ? stableKey : null,
        title: financialRecord.title,
        content: financialRecord.content,
        canonicalUrl: financialRecord.canonicalUrl,
        author: financialRecord.author,
        parentId: financialRecord.parentId,
        publishedAt: financialRecord.publishedAt,
        sourceUpdatedAt: financialRecord.sourceUpdatedAt,
        collectedAt,
        metadata: financialRecord.metadata,
      });

      acceptedCount += 1;
      if (outcome.action === 'inserted') {
        insertedCount += 1;
      } else if (outcome.action === 'updated') {
        updatedCount += 1;
      } else {
        unchangedCount += 1;
      }
    }

    return {
      acceptedCount,
      rejectedCount,
      duplicateCount,
      insertedCount,
      updatedCount,
      unchangedCount,
      errors,
    };
  }
}
