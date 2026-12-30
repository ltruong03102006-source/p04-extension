import { z } from 'zod';
import { hasTelegramDomEvidence, TELEGRAM_DOM_PROVENANCE_VERSION } from '@/core/contracts/telegram-provenance';
import { getFacebookRecordLink } from '@/core/contracts/facebook-provenance';
import { hasZaloDomEvidence } from '@/core/contracts/zalo-provenance';
import {
  authorizedSocialTargetSchema,
  SOCIAL_INGESTION_VERIFICATION_VERSION,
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
import { SocialDataQualityGate, type SocialQualityResult } from './social-quality-gate';
import type { SocialCollectionRunRecorder } from './social-run-recorder';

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
  if (!target.scopeVerified) {
    return { method: null, reason: 'scope_not_verified' };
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

  register(
    rawTarget: z.input<typeof authorizedSocialTargetSchema>,
  ): AuthorizedSocialTarget {
    const target = authorizedSocialTargetSchema.parse(rawTarget);
    this.targets.set(this.key(target.source, target.containerId), target);
    return target;
  }

  replaceSource(
    source: SocialSourceId,
    rawTargets: readonly AuthorizedSocialTarget[],
    sourceEnabled = true,
  ): void {
    const targets = rawTargets
      .filter((target) => target.source === source)
      .map((target) => authorizedSocialTargetSchema.parse(target));
    for (const [key, target] of this.targets) {
      if (target.source === source) {
        this.targets.delete(key);
      }
    }
    for (const target of targets) {
      this.register({ ...target, enabled: sourceEnabled && target.enabled });
    }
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
      target.permissionStatus !== 'authorized' ||
      target.scopeVerified !== true
    ) {
      return false;
    }
    return target.preferredMethod === method;
  }
}

export interface SocialIngestionResult {
  readonly receivedCount: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly quarantinedCount: number;
  readonly duplicateCount: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly failedCount: number;
  readonly errors: readonly StructuredError[];
}

export interface BoundedSocialEventIngestorOptions {
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly persistence: RecordPersistencePort;
  readonly qualityGate?: SocialDataQualityGate;
  readonly quarantine?: {
    store(
      record: SocialRecord,
      result: SocialQualityResult,
      authorizationCheck?: () => Promise<boolean>,
    ): Promise<{ readonly observationCount: number }>;
  };
  readonly authorizeAtCommit?: (record: SocialRecord) => Promise<boolean>;
  readonly transactionalAuthorizationCheck?: (
    record: SocialRecord,
  ) => () => Promise<boolean>;
  readonly maxBatchSize?: number;
  readonly runRecorder?: SocialCollectionRunRecorder;
}

export class BoundedSocialEventIngestor {
  private readonly maxBatchSize: number;
  private readonly qualityGate: SocialDataQualityGate;

  constructor(private readonly options: BoundedSocialEventIngestorOptions) {
    this.maxBatchSize = Math.max(1, Math.min(100, options.maxBatchSize ?? 25));
    this.qualityGate = options.qualityGate ?? new SocialDataQualityGate();
  }

  async ingest(
    rawEvents: readonly unknown[],
    source: SocialSourceId,
    method: SocialCollectionMethod,
    collectedAt: string,
    expectedContainerId?: string,
    recordRun = true,
  ): Promise<SocialIngestionResult> {
    const result = await this.ingestBatch(rawEvents,source,method,collectedAt,expectedContainerId);
    if (recordRun && this.options.runRecorder) {
      await this.options.runRecorder.record({sourceId:source,scopeId:expectedContainerId??'social-batch',trigger:method==='dom'?'social_event':'manual_run',startedAt:collectedAt,counts:result,error:result.errors[0]??null});
    }
    return result;
  }

  private async ingestBatch(rawEvents:readonly unknown[],source:SocialSourceId,method:SocialCollectionMethod,collectedAt:string,expectedContainerId?:string):Promise<SocialIngestionResult> {
    if (rawEvents.length > this.maxBatchSize) {
      return {
        receivedCount: rawEvents.length,
        acceptedCount: 0,
        rejectedCount: rawEvents.length,
        quarantinedCount: 0,
        duplicateCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        failedCount: 0,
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
    let quarantinedCount = 0;
    let duplicateCount = 0;
    let acceptedCount = 0;
    let insertedCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;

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
        expectedContainerId !== undefined &&
        event.containerId !== expectedContainerId
      ) {
        rejectedCount += 1;
        errors.push(
          createStructuredError({
            code: 'SCOPE_NOT_ALLOWED',
            category: 'PERMISSION_DENIED',
            message: 'Social event scope does not match the authorized batch scope.',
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

      const quality = this.qualityGate.evaluate(event, {
        source,
        scopeId: expectedContainerId ?? event.containerId,
        runId: null,
        evaluatedAt: collectedAt,
      });
      const authorizationCheck = this.options.transactionalAuthorizationCheck?.(event);
      if (
        !this.options.targetRegistry.isAuthorizedForMethod(
          event.source,
          event.containerId,
          method,
        ) ||
        (this.options.authorizeAtCommit &&
          !(await this.options.authorizeAtCommit(event)))
      ) {
        rejectedCount += 1;
        errors.push(createStructuredError({
          code: 'AUTHORIZATION_REVOKED',
          category: 'PERMISSION_DENIED',
          message: 'Social collection authorization was revoked.',
          sourceId: source,
          retryable: false,
        }));
        continue;
      }
      if (quality.decision === 'rejected') {
        rejectedCount += 1;
        errors.push(createStructuredError({
          code: quality.reasons[0] ?? 'INVALID_RECORD_SCHEMA',
          category: 'VALIDATION_ERROR',
          message: 'Social record failed quality validation.',
          sourceId: source,
          retryable: false,
        }));
        continue;
      }
      if (quality.decision === 'quarantined') {
        if (!this.options.quarantine) {
          failedCount += 1;
          errors.push(createStructuredError({
            code: 'QUARANTINE_UNAVAILABLE',
            category: 'STORAGE_ERROR',
            message: 'Social quarantine storage is unavailable.',
            sourceId: source,
            retryable: true,
          }));
          continue;
        }
        try {
          const stored = await this.options.quarantine.store(
            event,
            quality,
            authorizationCheck,
          );
          if (stored.observationCount === 1) {
            quarantinedCount += 1;
          } else {
            duplicateCount += 1;
          }
        } catch {
          failedCount += 1;
          errors.push(createStructuredError({
            code: 'QUARANTINE_WRITE_FAILED',
            category: 'STORAGE_ERROR',
            message: 'Unable to store social quarantine candidate.',
            sourceId: source,
            retryable: true,
          }));
        }
        continue;
      }

      const stableKey = buildSocialStableKey(event);
      if (seenKeys.has(stableKey)) {
        duplicateCount += 1;
        continue;
      }
      acceptedCount += 1;
      try {
        const financialRecord = toFinancialRecordFromSocial(event);
        const lookup = await this.options.persistence.lookupPrefetchStatus(
          {
            sourceId: event.source,
            scopeId: event.containerId,
            externalId: event.externalId,
            type: event.type,
            canonicalUrl: financialRecord.canonicalUrl,
            publishedAt: event.publishedAt,
            sourceUpdatedAt: event.updatedAt,
            revision: event.updatedAt,
          },
          { identityScope: event.containerId, includeCurrentRecord: event.collectionMethod === 'dom' },
        );
        if (lookup.status === 'identity-conflict') {
          if (!this.options.quarantine) {
            throw new Error('QUARANTINE_UNAVAILABLE');
          }
          const stored = await this.options.quarantine.store(event, {
            ...quality,
            decision: 'quarantined',
            reasons: ['IDENTITY_CONFLICT'],
          }, authorizationCheck);
          if (stored.observationCount === 1) {
            quarantinedCount += 1;
          } else {
            duplicateCount += 1;
          }
          acceptedCount -= 1;
          continue;
        }
        const prior = lookup.currentRecord;
        const priorTimestampVerified = prior && (
          (event.source==='telegram'&&hasTelegramDomEvidence(prior))||
          (event.source==='facebook'&&getFacebookRecordLink(prior)!==null&&prior.metadata['timestampVerified']===true)||
          (event.source==='zalo'&&hasZaloDomEvidence(prior)&&prior.metadata['publishedAtPrecision']==='minute'));
        const preserveDate = event.collectionMethod === 'dom' && prior && prior.publishedAt && priorTimestampVerified &&
          (financialRecord.publishedAt === null || (event.metadata['publishedAtPrecision'] === 'minute' &&
            prior.metadata['publishedAtPrecision'] === 'second' && prior.publishedAt.slice(0,16) === financialRecord.publishedAt.slice(0,16)));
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
          publishedAt: preserveDate ? prior.publishedAt : financialRecord.publishedAt,
          sourceUpdatedAt: financialRecord.sourceUpdatedAt,
          collectedAt,
          stableContentMetadata: {
            socialVerificationVersion: SOCIAL_INGESTION_VERIFICATION_VERSION,
            ...(event.source === 'telegram' && event.collectionMethod === 'dom' && hasTelegramDomEvidence(financialRecord)
              ? { telegramDomEvidenceRevision: TELEGRAM_DOM_PROVENANCE_VERSION } : {}),
            ...(event.source==='facebook'&&event.collectionMethod==='dom'&&getFacebookRecordLink(financialRecord)?{facebookDomLinkRevision:1}:{}),
            ...(event.source==='zalo'&&event.collectionMethod==='dom'&&hasZaloDomEvidence(financialRecord)?{zaloDomEvidenceRevision:2}:{}),
          },
          metadata: {
            ...financialRecord.metadata,
            ...(preserveDate ? {publishedAtPrecision:prior.metadata['publishedAtPrecision'] ?? null,
              ...(prior.metadata['timestampVerified']===true?{timestampVerified:true}:{})} : {}),
            socialVerificationVersion: SOCIAL_INGESTION_VERIFICATION_VERSION,
            socialQualityDecision: 'accepted',
            socialQualityPolicyVersion: quality.policyVersion,
          },
          ...(authorizationCheck ? { authorizationCheck } : {}),
        });
        seenKeys.add(stableKey);
        if (outcome.action === 'inserted') {
          insertedCount += 1;
        } else if (outcome.action === 'updated') {
          updatedCount += 1;
        } else {
          unchangedCount += 1;
        }
      } catch {
        failedCount += 1;
        errors.push(createStructuredError({
          code: 'SOCIAL_PERSISTENCE_FAILED',
          category: 'STORAGE_ERROR',
          message: 'Unable to persist authorized social record.',
          sourceId: source,
          retryable: true,
        }));
      }
    }

    return {
      receivedCount: rawEvents.length,
      acceptedCount,
      rejectedCount,
      quarantinedCount,
      duplicateCount,
      insertedCount,
      updatedCount,
      unchangedCount,
      failedCount,
      errors,
    };
  }
}
