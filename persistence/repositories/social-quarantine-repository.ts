import type { SocialRecord } from '@/core/contracts';
import type { HashService } from '@/core/identity';
import type { FinancialCollectorDatabase } from '../database/database';
import type { SocialQuarantineEntity } from '../entities/entities';

export class DexieSocialQuarantineRepository {
  constructor(
    private readonly db: FinancialCollectorDatabase,
    private readonly hashService: HashService,
  ) {}

  async store(record: SocialRecord, result: {
    readonly reasons: readonly string[];
    readonly policyVersion: number;
    readonly evaluatedAt: string;
  }, authorizationCheck?: () => Promise<boolean>): Promise<SocialQuarantineEntity> {
    const reference = record.externalId?.trim() || null;
    const identityMaterial = reference !== null
      ? ['external', reference]
      : ['unresolved', record.content ?? '', record.parentId, record.sourceUrl];
    const quarantineId = `sq_v2_${await this.hashService.sha256(JSON.stringify([
      record.source,
      record.type,
      record.containerId,
      identityMaterial,
    ]))}`;
    return this.db.transaction('rw', [this.db.socialQuarantine, this.db.settings], async () => {
      if (authorizationCheck && !(await authorizationCheck())) {
        throw new Error('AUTHORIZATION_REVOKED');
      }
      const existing = await this.db.socialQuarantine.get(quarantineId);
      const entity: SocialQuarantineEntity = {
        quarantineId,
        sourceId: record.source,
        scopeId: record.containerId,
        collectionMethod: record.collectionMethod,
        candidateReference: reference,
        contentPreview: null,
        reasons: [...result.reasons],
        policyVersion: result.policyVersion,
        firstObservedAt: existing?.firstObservedAt ?? result.evaluatedAt,
        lastObservedAt: result.evaluatedAt,
        observationCount: (existing?.observationCount ?? 0) + 1,
        reviewStatus: 'pending',
      };
      if (!existing && await this.db.socialQuarantine.count() >= 500) {
        throw new Error('SOCIAL_QUARANTINE_CAPACITY_EXCEEDED');
      }
      await this.db.socialQuarantine.put(entity);
      return entity;
    });
  }

  count(): Promise<number> {
    return this.db.socialQuarantine.count();
  }
}
