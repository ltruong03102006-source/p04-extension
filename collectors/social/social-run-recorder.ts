import type { SocialSourceId } from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import type { CollectionRunEntity } from '@/persistence';
import { createEmptyRunMetrics, type CollectionTrigger } from '../policies';

export interface SocialRunMetricsInput {
  readonly receivedCount: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly quarantinedCount: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly failedCount: number;
  readonly duplicateCount?: number;
  readonly checkpointCommitted?: boolean;
}

export class SocialCollectionRunRecorder {
  constructor(private readonly repository: {save(run:CollectionRunEntity):Promise<void>}, private readonly now:()=>number = ()=>Date.now()) {}

  async record(input:{sourceId:SocialSourceId; scopeId:string; trigger:CollectionTrigger; startedAt:string; counts:SocialRunMetricsInput; error:StructuredError|null}):Promise<void> {
    const completedAt = new Date(this.now()).toISOString();
    const counts = input.counts;
    await this.repository.save({
      runId:'social_run_'+crypto.randomUUID(), sourceId:input.sourceId,scopeId:input.scopeId,mode:'incremental',trigger:input.trigger,
      status:counts.failedCount>0?'failed':'completed',attempt:1,startedAt:input.startedAt,completedAt,
      metrics:{...createEmptyRunMetrics(),receivedCount:counts.receivedCount,fetchedCount:counts.receivedCount,
        acceptedCount:counts.acceptedCount,rejectedCount:counts.rejectedCount,quarantinedCount:counts.quarantinedCount,
        insertedCount:counts.insertedCount,updatedCount:counts.updatedCount,unchangedCount:counts.unchangedCount,
        duplicateCount:counts.duplicateCount??0,failedCount:counts.failedCount,checkpointCommitted:counts.checkpointCommitted??false,
        durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(input.startedAt))},
      error:input.error,leaseGeneration:0,
    });
  }
}
