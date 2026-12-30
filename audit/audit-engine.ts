import { KNOWN_SOURCE_IDS, socialSourceIdSchema, financialRecordSchema } from '@/core/contracts';
import { collectionEventSchema } from '@/core/events';
import { createStructuredError } from '@/core/errors';
import type { Collection, Table } from 'dexie';
import type { RecordEntity } from '@/persistence/entities/entities';
import type { FinancialCollectorDatabase } from '@/persistence/database/database';
import { AUDIT_MAX_FINDINGS, AUDIT_MAX_RECORDS, auditOptionsSchema, type AuditClassification, type AuditFinding, type AuditOptions, type AuditReport } from './audit-contracts';
import { assessRecord, addAssessmentReason, type RecordAssessment } from './audit-policy';

export type { AuditClassification, AuditReport } from './audit-contracts';
export const AUDIT_POLICY_VERSION = 2;
export const AUDIT_BATCH_SIZE = 100;
const emptyRelated=()=>({identities:0,versions:0,checkpoints:0,outbox:0,deliveries:0,quarantine:0});

const scanRows=async<T,K>(table:Table<T,K>,limit:number,visit:(rows:readonly T[])=>Promise<void>):Promise<number>=>{
  let scanned=0;
  while(scanned<limit){
    const rows=await table.toCollection().offset(scanned).limit(Math.min(AUDIT_BATCH_SIZE,limit-scanned)).toArray();
    if(rows.length===0)break;
    await visit(rows);scanned+=rows.length;
  }
  return scanned;
};

export class ExistingDataAuditEngine {
  private running=false;
  private readonly registeredSources:ReadonlySet<string>;
  constructor(private readonly database: FinancialCollectorDatabase, private readonly now: () => string = () => new Date().toISOString(), registeredSources:readonly string[]=[...KNOWN_SOURCE_IDS,...socialSourceIdSchema.options]) {
    this.registeredSources=new Set(registeredSources);
  }

  async run(options: AuditOptions = {}): Promise<AuditReport> {
    const parsed=auditOptionsSchema.parse(options);
    if(this.running)throw createStructuredError({code:'AUDIT_ALREADY_RUNNING',category:'SOURCE_UNAVAILABLE',message:'A read-only data audit is already running.',retryable:true});
    this.running=true;
    try{
      const startedAt=this.now();
      const auditRunId='audit_v2_'+crypto.randomUUID();
      const maxRecords=parsed.maxRecords??AUDIT_MAX_RECORDS;
      const db=this.database;
      const report=await db.transaction('r',[db.records,db.recordIdentities,db.recordVersions,db.checkpoints,db.outbox,db.deliveries,db.socialQuarantine], async()=>{
        const boundary=await db.records.orderBy('id').lastKey();
        const scanBoundary=boundary===undefined?null:String(boundary);
        const initialCount=parsed.sourceId?await db.records.where('sourceId').equals(parsed.sourceId).count():await db.records.count();
        const classifications:Record<AuditClassification,number>={verified:0,'needs-review':0,invalid:0,unauthorized:0};
        const reasonCounts:Record<string,number>={};
        const findings:AuditFinding[]=[];
        let findingsCount=0;
        const addFinding=(finding:AuditFinding):void=>{
          findingsCount+=1;
          for(const reason of finding.reasons)reasonCounts[reason]=(reasonCounts[reason]??0)+1;
          if(findings.length<AUDIT_MAX_FINDINGS)findings.push(finding);
        };
        const assessed:RecordAssessment[]=[];
        const identities=new Map<string,RecordAssessment>();
        let scannedCount=0;
        while(scannedCount<maxRecords&&scanBoundary!==null){
          const ordered:Collection<RecordEntity,string,RecordEntity>=parsed.sourceId?db.records.where('sourceId').equals(parsed.sourceId):db.records.orderBy('id');
          const batch:RecordEntity[]=await ordered.offset(scannedCount).limit(Math.min(AUDIT_BATCH_SIZE,maxRecords-scannedCount)).toArray();
          if(batch.length===0)break;
          for(const row of batch){
            const result=assessRecord(row,this.registeredSources);
            for(const key of result.identityKeys){
              const first=identities.get(key);
              if(first&&first.recordId!==result.recordId){
                addAssessmentReason(first,'needs-review','AUDIT_DUPLICATE_IDENTITY');
                addAssessmentReason(result,'needs-review','AUDIT_DUPLICATE_IDENTITY');
              }else identities.set(key,result);
            }
            assessed.push(result);scannedCount+=1;
          }
        }
        for(const result of assessed){
          classifications[result.classification]+=1;
          if(result.reasons.length)addFinding({store:'records',referenceId:result.recordId,recordId:result.recordId,sourceId:result.sourceId,classification:result.classification,reasons:result.reasons});
        }
        const relatedStoreCounts={
          identities:await db.recordIdentities.count(),versions:await db.recordVersions.count(),checkpoints:await db.checkpoints.count(),
          outbox:await db.outbox.count(),deliveries:await db.deliveries.count(),quarantine:await db.socialQuarantine.count(),
        };
        const relatedScannedCounts=emptyRelated();
        const related=(store:AuditFinding['store'],referenceId:string,recordId:string|null,sourceId:string|null,reasons:string[]):void=>{
          if(reasons.length)addFinding({store,referenceId,recordId,sourceId,classification:'invalid',reasons});
        };
        relatedScannedCounts.identities=await scanRows(db.recordIdentities,maxRecords,async(rows)=>{
          const parents=await db.records.bulkGet(rows.map(row=>row.recordId));
          rows.forEach((row,index)=>{
            const parent=parents[index];const reasons:string[]=[];
            if(!parent)reasons.push('AUDIT_ORPHAN_IDENTITY');
            else if(row.sourceId!==parent.sourceId||row.contentType!==parent.type||row.identityScope!==parent.identityScope)reasons.push('AUDIT_IDENTITY_PROVENANCE_MISMATCH');
            related('identities',row.identityKey,row.recordId,row.sourceId,reasons);
          });
        });
        relatedScannedCounts.versions=await scanRows(db.recordVersions,maxRecords,async(rows)=>{
          const parents=await db.records.bulkGet(rows.map(row=>row.recordId));
          rows.forEach((row,index)=>{
            const parent=parents[index];const reasons:string[]=[];const parsed=financialRecordSchema.safeParse(row.snapshot);
            if(!parent)reasons.push('AUDIT_ORPHAN_VERSION');
            if(!parsed.success||parsed.data.id!==row.recordId||parsed.data.version!==row.version||parsed.data.contentHash!==row.contentHash||
              (parent&&(parsed.data.sourceId!==parent.sourceId||row.version>parent.version)))reasons.push('AUDIT_VERSION_MISMATCH');
            related('versions',JSON.stringify([row.recordId,row.version]),row.recordId,parsed.success?parsed.data.sourceId:null,reasons);
          });
        });
        relatedScannedCounts.outbox=await scanRows(db.outbox,maxRecords,async(rows)=>{
          const parents=await db.records.bulkGet(rows.map(row=>row.recordId));
          const versions=await db.recordVersions.bulkGet(rows.map(row=>[row.recordId,row.recordVersion]));
          rows.forEach((row,index)=>{
            const parent=parents[index],version=versions[index];const reasons:string[]=[];
            const event=collectionEventSchema.safeParse({eventId:row.eventId,schemaVersion:row.schemaVersion,eventType:row.eventType,recordId:row.recordId,recordVersion:row.recordVersion,occurredAt:row.occurredAt,payload:row.payload});
            if(!parent)reasons.push('AUDIT_ORPHAN_OUTBOX');
            if(!version)reasons.push('AUDIT_OUTBOX_VERSION_MISSING');
            if(!event.success||(event.success&&(row.sourceId!==event.data.payload.sourceId||row.contentType!==event.data.payload.type|| (version&&event.data.payload.contentHash!==version.contentHash))))reasons.push('AUDIT_OUTBOX_MISMATCH');
            related('outbox',row.eventId,row.recordId,row.sourceId,reasons);
          });
        });
        relatedScannedCounts.deliveries=await scanRows(db.deliveries,maxRecords,async(rows)=>{
          const events=await db.outbox.bulkGet(rows.map(row=>row.eventId));
          rows.forEach((row,index)=>{if(!events[index])related('deliveries',JSON.stringify([row.eventId,row.sinkId]),null,null,['AUDIT_ORPHAN_DELIVERY']);});
        });
        relatedScannedCounts.checkpoints=await scanRows(db.checkpoints,maxRecords,async(rows)=>{
          for(const row of rows)if(!this.registeredSources.has(row.sourceId)||typeof row.scopeId!=='string'||!row.scopeId.trim())related('checkpoints',JSON.stringify([row.sourceId,row.scopeId]),null,row.sourceId,['AUDIT_CHECKPOINT_SCOPE_UNVERIFIED']);
        });
        relatedScannedCounts.quarantine=await scanRows(db.socialQuarantine,maxRecords,async(rows)=>{
          for(const row of rows)if(!this.registeredSources.has(row.sourceId)||typeof row.scopeId!=='string'||!row.scopeId.trim())related('quarantine',row.quarantineId,null,row.sourceId,['AUDIT_QUARANTINE_SCOPE_UNVERIFIED']);
        });
        const relatedUnscannedCount=Object.values(relatedStoreCounts).reduce((sum,v)=>sum+v,0)-Object.values(relatedScannedCounts).reduce((sum,v)=>sum+v,0);
        const unscannedCount=Math.max(0,initialCount-scannedCount);
        return {scanBoundary,scannedCount,unscannedCount,classifications,reasonCounts,relatedStoreCounts,relatedScannedCounts,relatedUnscannedCount,findingsCount,findingsTruncated:findingsCount>findings.length,findings};
      });
      return {auditRunId,status:report.unscannedCount===0&&report.relatedUnscannedCount===0?'completed':'partial',policyVersion:AUDIT_POLICY_VERSION,startedAt,completedAt:this.now(),...report};
    }finally{this.running=false;}
  }
}
