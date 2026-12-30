import 'fake-indexeddb/auto';
import { describe, expect, it, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExistingDataAuditEngine } from '@/audit/audit-engine';
import { auditReportSchema } from '@/audit/audit-contracts';
import { ExistingDataAuditPanel } from '@/features/dashboard/components/existing-data-audit-panel';
import { SourceRegistry } from '@/collectors/registry';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import { FinancialCollectorDatabase, initializeDatabase, closeDatabase, RecordPersistenceService, DexieFinancialRecordRepository, DexieRecordVersionRepository } from '@/persistence';
import type { RecordEntity } from '@/persistence/entities/entities';
import { WebCryptoHashService } from '@/infrastructure/crypto';

const stamp='2026-12-30T06:30:00.000Z';
const dbs:FinancialCollectorDatabase[]=[];
let counter=0;
afterEach(async()=>{for(const db of dbs.splice(0)){closeDatabase(db);await FinancialCollectorDatabase.delete(db.name);}});
const setup=async()=>{
  const db=new FinancialCollectorDatabase('phase7-regression-'+(++counter));await initializeDatabase(db);dbs.push(db);
  const engine=new ExistingDataAuditEngine(db,()=>stamp);
  const persistence=new RecordPersistenceService({db,hashService:new WebCryptoHashService(),now:()=>stamp});
  return {db,engine,persistence};
};
const marker={socialVerificationVersion:1,socialQualityDecision:'accepted',socialQualityPolicyVersion:2,identityConfidence:'high',containerId:'-1001234',collectionMethod:'official-api',chatType:'channel'};
const fixture=(id:string,patch:Partial<RecordEntity>={}):RecordEntity=>({schemaVersion:1,id,sourceId:'telegram',externalId:'42',type:'post',title:'Fixture',content:'Synthetic financial post',canonicalUrl:null,author:null,parentId:null,publishedAt:stamp,sourceUpdatedAt:null,firstCollectedAt:stamp,lastCollectedAt:stamp,contentHash:'synthetic-hash-'+id,version:1,metadata:marker,identityScope:'-1001234',...patch});

describe('Phase 7 read-only audit regression',()=>{
  it('detects both distinct record IDs representing the same source, scope, type and external ID',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([fixture('duplicate-a'),fixture('duplicate-b')]);
    const result=await engine.run();
    expect(result).toMatchObject({scannedCount:2,classifications:{verified:0,'needs-review':2},reasonCounts:{AUDIT_DUPLICATE_IDENTITY:2}});
    expect(result.findings.filter(f=>f.reasons.includes('AUDIT_DUPLICATE_IDENTITY')).map(f=>f.recordId)).toEqual(['duplicate-a','duplicate-b']);
    expect(await db.records.count()).toBe(2);
  });
  it('does not falsely merge same external ID in two different scopes or same content with other ID',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([fixture('scope-a'),fixture('scope-b',{identityScope:'-1005678',metadata:{...marker,containerId:'-1005678'}}),fixture('different-item',{externalId:'43'})]);
    const result=await engine.run();expect(result.classifications.verified).toBe(3);
  });
  it('flags provenance mismatch despite a high-confidence marker',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([
      fixture('wrong-source',{canonicalUrl:'https://www.facebook.com/groups/999/posts/42',identityScope:'-1009999'}),
      fixture('wrong-peer',{externalId:'43',metadata:{...marker,sourceUrl:'https://web.telegram.org/a/#-1009999?msg=43'}})
    ]);
    const result=await engine.run();
    expect(result.classifications.invalid).toBe(2);expect(result.reasonCounts.AUDIT_PROVENANCE_MISMATCH).toBe(2);
  });
  it('flags empty content, UI noise and sensitive metadata but permits valid media-only posts',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([
      fixture('empty',{externalId:'43',content:null,title:null}),
      fixture('noise',{externalId:'44',content:'Like',metadata:{...marker,elementRole:'button'}}),
      fixture('sensitive',{externalId:'45',metadata:{...marker,access_token:'synthetic-not-real'}}),
      fixture('media',{externalId:'46',content:null,metadata:{...marker,hasMedia:true}})
    ]);
    const result=await engine.run();expect(result).toMatchObject({classifications:{verified:1,invalid:3},reasonCounts:{AUDIT_EMPTY_CONTENT:1,AUDIT_UI_NOISE_DETECTED:1,AUDIT_SENSITIVE_METADATA:1}});
    expect(JSON.stringify(result)).not.toContain('synthetic-not-real');
  });
  it('classifies private-chat evidence as unauthorized and Zalo as pending proof',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([fixture('private',{metadata:{...marker,chatType:'private'}}),fixture('zalo',{sourceId:'zalo',type:'message',metadata:{...marker,chatType:'group'}})]);
    const result=await engine.run();expect(result.classifications).toMatchObject({unauthorized:1,'needs-review':1,verified:0});
  });
  it('does not verify arbitrary unregistered source slugs',async()=>{
    const {db,engine}=await setup();await db.records.put(fixture('unknown',{sourceId:'unknown-fixture',canonicalUrl:'https://example.invalid/post/42'}));
    expect(await engine.run()).toMatchObject({classifications:{verified:0,'needs-review':1},reasonCounts:{AUDIT_UNKNOWN_SOURCE:1}});
  });
  it('compares timestamps chronologically even if precision differs and rejects actual reversed time',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([fixture('equal-time',{firstCollectedAt:'2026-12-30T06:30:00Z',lastCollectedAt:stamp}),fixture('reversed',{externalId:'43',lastCollectedAt:'2026-12-30T06:29:59.000Z'})]);
    expect(await engine.run()).toMatchObject({classifications:{verified:1,invalid:1},reasonCounts:{AUDIT_INVALID_TIMESTAMP:1}});
  });
  it('reports orphan identity, version, outbox and delivery while preserving every row',async()=>{
    const {db,engine,persistence}=await setup();
    const result=await persistence.persist({sourceId:'telegram',type:'post',identityScope:'-1001234',externalId:'42',title:'Fixture',content:'Synthetic',canonicalUrl:null,author:null,parentId:null,publishedAt:stamp,sourceUpdatedAt:null,collectedAt:stamp,metadata:marker});
    await db.records.delete(result.recordId);
    await db.deliveries.put({eventId:'nonexistent-fixture-event',sinkId:'file-export',status:'pending',batchId:null,attempt:1,nextRetryAt:null,leaseOwnerId:null,leaseExpiresAt:null,lastError:null,updatedAt:stamp});
    const before={identities:await db.recordIdentities.toArray(),versions:await db.recordVersions.toArray(),outbox:await db.outbox.toArray(),deliveries:await db.deliveries.toArray()};
    const report=await engine.run();
    expect(report.scannedCount).toBe(0);expect(report.relatedStoreCounts.outbox).toBe(1);
    expect(report.reasonCounts).toMatchObject({AUDIT_ORPHAN_IDENTITY:1,AUDIT_ORPHAN_VERSION:1,AUDIT_ORPHAN_OUTBOX:1,AUDIT_ORPHAN_DELIVERY:1});
    expect(await db.recordIdentities.toArray()).toEqual(before.identities);expect(await db.recordVersions.toArray()).toEqual(before.versions);expect(await db.outbox.toArray()).toEqual(before.outbox);expect(await db.deliveries.toArray()).toEqual(before.deliveries);
  });
  it('bounded source-specific scan preserves records and reports incomplete related coverage',async()=>{
    const {db,engine}=await setup();await db.records.bulkPut([fixture('a-other',{sourceId:'cafef',canonicalUrl:'https://cafef.vn/a'}),fixture('b-telegram'),fixture('c-telegram',{externalId:'43'})]);
    const before=await db.records.toArray();const report=await engine.run({sourceId:'telegram',maxRecords:1});
    expect(report).toMatchObject({scannedCount:1,unscannedCount:1,status:'partial'});expect(await db.records.toArray()).toEqual(before);
  });
  it('preserves valid URL-identified news without falsely treating null external ID as invalid',async()=>{
    const {db,engine}=await setup();await db.records.put(fixture('url-only',{sourceId:'cafef',type:'news',externalId:null,canonicalUrl:'https://cafef.vn/article-1',identityScope:null,metadata:{}}));
    expect((await engine.run()).classifications.verified).toBe(1);
  });
  it('exposes strict read-only audit via the real message router and rejects untrusted sender and extra write options',async()=>{
    const {db,engine,persistence}=await setup();await db.records.put(fixture('old',{metadata:{containerId:'-1001234'}}));
    const before=await db.records.toArray();
    const router=createMessageRouter({registry:new SourceRegistry(),extensionId:'fixture-extension',audit:engine,persistence:{ensureReady:()=>initializeDatabase(db),service:persistence,recordRepository:new DexieFinancialRecordRepository(db),versionRepository:new DexieRecordVersionRepository(db)}});
    const sender={id:'fixture-extension',url:'chrome-extension://fixture-extension/sidepanel.html'};
    expect(await router({type:'audit.run',payload:{maxRecords:10}},{id:'wrong',url:'https://example.invalid'})).toMatchObject({ok:false,error:{code:'UNAUTHORIZED_SENDER'}});
    expect(await router({type:'audit.run',payload:{maxRecords:10,delete:true}},sender)).toMatchObject({ok:false});
    const response=await router({type:'audit.run',payload:{maxRecords:10}},sender);
    expect(response.ok).toBe(true);
    if(response.ok)expect(auditReportSchema.parse(response.data)).toMatchObject({scannedCount:1,findingsCount:1,findings:[{recordId:'old',reasons:['AUDIT_LEGACY_UNVERIFIED']}]});
    expect(await db.records.toArray()).toEqual(before);expect(await db.outbox.count()).toBe(0);
  });
  it('renders an explicitly read-only audit entry point in dashboard UI',()=>{
    const markup=renderToStaticMarkup(createElement(ExistingDataAuditPanel));
    expect(markup).toContain('Chạy audit chỉ đọc');expect(markup).toContain('không xóa, sửa');
  });
});