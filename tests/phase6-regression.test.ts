import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OverviewScreen } from '@/features/dashboard/screens/overview-screen';
import type { ExtensionSnapshot } from '@/features/dashboard/status-store';
import { createEmptyRunMetrics } from '@/collectors/policies';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor, SocialCollectionRunRecorder } from '@/collectors/social';
import { buildSocialStableKey, socialRecordSchema } from '@/core/contracts';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import { FileExportSink, type DownloadExecutionResult, type FileDownloadPort } from '@/delivery/sinks';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { FinancialCollectorDatabase, initializeDatabase, closeDatabase, RecordPersistenceService, DexieCollectionRunRepository, DexieFinancialRecordRepository, DexieOutboxRepository, DexieDeliveryStateRepository, DexieExportBatchRepository, DexieSocialQuarantineRepository } from '@/persistence';

const stamp='2026-12-30T06:30:00.000Z';
const peer='-1001234';
const dbs:FinancialCollectorDatabase[]=[];
let seq=0;
afterEach(async()=>{for(const db of dbs.splice(0)){closeDatabase(db);await FinancialCollectorDatabase.delete(db.name);}});
const setup=async()=>{
  const db=new FinancialCollectorDatabase('phase6-regression-'+(++seq)); await initializeDatabase(db); dbs.push(db);
  const hashService=new WebCryptoHashService();
  const persistence=new RecordPersistenceService({db,hashService,now:()=>stamp});
  const registry=new AuthorizedSocialTargetRegistry();
  registry.register({source:'telegram',containerId:peer,containerType:'channel',displayName:'Fixture',enabled:true,scopeVerified:true,preferredMethod:'official-api',permissionStatus:'authorized',collectionStatus:'ready'});
  const runRepository=new DexieCollectionRunRepository(db);
  const ingestor=new BoundedSocialEventIngestor({targetRegistry:registry,persistence,quarantine:new DexieSocialQuarantineRepository(db,hashService),runRecorder:new SocialCollectionRunRecorder(runRepository,()=>Date.parse(stamp))});
  const files:string[]=[];
  let state:DownloadExecutionResult['state']='complete';
  const downloader:FileDownloadPort={saveFile:async(input)=>{files.push(input.content);return {downloadId:files.length,filename:input.filename,state,errorMessage:state==='interrupted'?'synthetic interruption':null};}};
  const dispatcher=new DeliveryDispatcher({recordRepository:new DexieFinancialRecordRepository(db),outboxRepository:new DexieOutboxRepository(db),deliveryStateRepository:new DexieDeliveryStateRepository(db),exportBatchRepository:new DexieExportBatchRepository(db),fileSink:new FileExportSink({downloader}),downloader,excludeMock:true,now:()=>Date.parse(stamp)});
  return {db,persistence,ingestor,dispatcher,files,runRepository,setState:(s:DownloadExecutionResult['state'])=>{state=s;}};
};
const record=(id:string,content:string|null='Synthetic financial report',confidence:'high'|'low'='high')=>{
  const identity={source:'telegram' as const,type:'post' as const,containerId:peer,externalId:id};
  return socialRecordSchema.parse({...identity,id:buildSocialStableKey(identity),schemaVersion:1,containerName:'Fixture',content,parentId:null,rootId:id,publishedAt:stamp,updatedAt:null,collectedAt:stamp,sourceUrl:null,collectionMethod:'official-api',identityConfidence:confidence,metadata:{hasMedia:false}});
};
const ingest=async(h:Awaited<ReturnType<typeof setup>>,ids:string[])=>h.ingestor.ingest(ids.map(id=>record(id)),'telegram','official-api',stamp);
const persistLegacy=(h:Awaited<ReturnType<typeof setup>>,id='legacy',sourceId='telegram')=>h.persistence.persist({sourceId,externalId:id,identityScope:peer,type:'post',title:'Fixture',content:'Synthetic financial report',canonicalUrl:null,author:null,parentId:null,publishedAt:stamp,sourceUpdatedAt:null,collectedAt:stamp,metadata:{identityConfidence:'low',containerId:peer}});
const snapshot=(recentRuns:ExtensionSnapshot['recentRuns']):ExtensionSnapshot=>({phase:'ready',systemStatus:null,sources:[],storageStatus:null,storageStats:null,engineStatus:null,recentRuns,deliveryOverview:null,fireAntAuth:null,error:null});
const run=(date:string,counts:Partial<ReturnType<typeof createEmptyRunMetrics>>)=>({runId:'fixture-'+date,sourceId:'telegram',scopeId:peer,mode:'incremental' as const,trigger:'social_event' as const,status:'completed' as const,attempt:1,startedAt:date,completedAt:date,metrics:{...createEmptyRunMetrics(),...counts},error:null});
describe('Phase 6 statistics and delivery regression',()=>{
  it('only accepted rows contribute to verified counts, outbox and snapshot and actual metrics',async()=>{
    const h=await setup();
    const result=await h.ingestor.ingest([record('1'),record('1'),record('2',null),record('3','Unverified fixture','low')],'telegram','official-api',stamp,peer);
    expect(result).toMatchObject({insertedCount:1,rejectedCount:1,quarantinedCount:1,duplicateCount:1});
    const stats=await h.persistence.getStatistics();
    expect(stats.verifiedRecordsBySource.telegram).toBe(1);expect(stats.quarantineCount).toBe(1);
    expect(await h.db.socialQuarantine.count()).toBe(1);expect(await h.db.outbox.count()).toBe(1);
    const runs=await h.runRepository.listRecent();
    expect(runs[0]).toMatchObject({sourceId:'telegram',scopeId:peer,status:'completed',metrics:{receivedCount:4,acceptedCount:1,rejectedCount:1,quarantinedCount:1,duplicateCount:1,insertedCount:1}});
    const snap=await h.dispatcher.exportSnapshot({format:'json',filter:{sourceId:'telegram'}});
    expect(snap.exportedCount).toBe(1);
    expect(JSON.parse(h.files[0]!).records).toEqual([expect.objectContaining({externalId:'1'})]);
  });
  it('incremental advances past already exported first page and reports all events',async()=>{
    const h=await setup(); await ingest(h,['1','2','3']);
    for(let i=0;i<3;i++) expect((await h.dispatcher.exportIncremental({format:'json',batchSize:1})).exportedCount).toBe(1);
    expect((await h.dispatcher.exportIncremental({format:'json',batchSize:1})).exportedCount).toBe(0);
    expect(await h.dispatcher.getOverview()).toMatchObject({totalEvents:3,totalRecords:3,deliveredCount:3,pendingCount:0});
    const ids=h.files.map((file)=>JSON.parse(file).events[0].eventId);
    expect(new Set(ids).size).toBe(3);
  });
  it('failed export reports zero success and only-failed retry advances past delivered rows',async()=>{
    const h=await setup(); await ingest(h,['1','2']);
    expect((await h.dispatcher.exportIncremental({format:'json',batchSize:1})).exportedCount).toBe(1);
    h.setState('interrupted');
    const result=await h.dispatcher.exportIncremental({format:'json',batchSize:1});
    expect(result.error).not.toBeNull();expect(result.exportedCount).toBe(0);
    expect(await h.dispatcher.getOverview()).toMatchObject({failedCount:1,deliveredCount:1});
    h.setState('complete');expect((await h.dispatcher.exportIncremental({format:'json',batchSize:1,onlyFailed:true})).exportedCount).toBe(1);
    expect(await h.dispatcher.getOverview()).toMatchObject({failedCount:0,deliveredCount:2,pendingCount:0});
  });
  it('processing download is not counted as success until completion and does not block later eligible events',async()=>{
    const h=await setup(); await ingest(h,['1','2']);h.setState('in_progress');
    const started=await h.dispatcher.exportIncremental({format:'json',batchSize:1});
    expect(started.exportedCount).toBe(0);expect(started.batch?.status).toBe('processing');
    h.setState('complete');expect((await h.dispatcher.exportIncremental({format:'json',batchSize:1})).exportedCount).toBe(1);
    expect(await h.dispatcher.getOverview()).toMatchObject({processingCount:1,deliveredCount:1});
    await h.dispatcher.reconcileDownloadState(1,'complete');
    expect(await h.dispatcher.getOverview()).toMatchObject({processingCount:0,deliveredCount:2});
  });
  it('holds historical unverifiable social and mock in storage without sending them through snapshot, replay, or incremental',async()=>{
    const h=await setup();await ingest(h,['1']);await persistLegacy(h);await persistLegacy(h,'mock-1','mock');
    const stats=await h.persistence.getStatistics();
    expect(stats).toMatchObject({totalRecords:3,heldSocialCount:1,verifiedRecordsBySource:{telegram:1,mock:1}});
    expect(await h.dispatcher.getOverview()).toMatchObject({totalRecords:1,totalEvents:1,pendingCount:1});
    expect((await h.dispatcher.exportSnapshot({format:'json'})).exportedCount).toBe(1);
    expect((await h.dispatcher.replayEvents({format:'json'})).exportedCount).toBe(1);
    expect((await h.dispatcher.exportIncremental({format:'json'})).exportedCount).toBe(1);
    expect(await h.db.records.count()).toBe(3);expect(await h.db.outbox.count()).toBe(3);
    expect(h.files.every((file)=>!file.includes('"externalId": "legacy"')&&!file.includes('"externalId": "mock-1"'))).toBe(true);
  });
  it('re-observed verified same item becomes eligible without deleting or exporting the legacy version',async()=>{
    const h=await setup();await persistLegacy(h,'5');
    expect((await h.dispatcher.exportSnapshot({format:'json'})).exportedCount).toBe(0);
    expect((await ingest(h,['5'])).updatedCount).toBe(1);
    expect(await h.db.records.count()).toBe(1);expect(await h.db.outbox.count()).toBe(2);
    expect((await h.dispatcher.replayEvents({format:'json'})).exportedCount).toBe(1);
    expect(JSON.parse(h.files.at(-1)!).events).toEqual([expect.objectContaining({recordVersion:2})]);
  });
  it('snapshot failure and in-progress downloads do not claim completed exports',async()=>{
    const h=await setup();await ingest(h,['1']);
    h.setState('in_progress');expect((await h.dispatcher.exportSnapshot({format:'json'})).exportedCount).toBe(0);
    h.setState('interrupted');const result=await h.dispatcher.replayEvents({format:'json'});
    expect(result.exportedCount).toBe(0);expect(result.error).not.toBeNull();
    expect((await h.dispatcher.getOverview()).pendingCount).toBe(1);
  });
  it('recent runs label counts previous calendar-day rows and renders independent quality metrics',()=>{
    const markup=renderToStaticMarkup(createElement(OverviewScreen,{snapshot:snapshot([run('2026-12-29T06:00:00.000Z',{insertedCount:7,rejectedCount:2,quarantinedCount:3,duplicateCount:4})]),onNavigate:()=>{}}));
    expect(markup).toContain('Mới gần đây</span><span class="kpi-value">7</span>');
    expect(markup).toContain('2 bị từ chối');expect(markup).toContain('3 cách ly');expect(markup).toContain('4 trùng lặp');
  });
  it('dashboard includes configured social sources even before records are accepted',()=>{
    const s={...snapshot([]),socialSources:[{sourceId:'telegram' as const,enabled:true,status:'waiting',lastSuccessfulRunAt:null},{sourceId:'zalo' as const,enabled:false,status:'disabled',lastSuccessfulRunAt:null}]};
    const markup=renderToStaticMarkup(createElement(OverviewScreen,{snapshot:s,onNavigate:()=>{}}));
    expect(markup).toContain('Nguồn đã bật</span><span class="kpi-value">1/2</span>');expect(markup).toContain('Telegram');expect(markup).toContain('Zalo');
  });
});