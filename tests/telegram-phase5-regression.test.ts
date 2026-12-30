import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramBotClient, TelegramSourceAdapter, normalizeTelegramWebItem } from '@/collectors/adapters/telegram';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor, SocialCollectionRunRecorder } from '@/collectors/social';
import { CollectionScheduler } from '@/collectors/scheduler';
import { COLLECTION_DESIRED_STATE_KEY } from '@/collectors/policies';
import { TelegramSessionTokenStore } from '@/infrastructure/auth';
import { createTelegramMessageHandler, DEFAULT_TELEGRAM_CONFIG, TELEGRAM_CONFIG_STORAGE_KEY } from '@/infrastructure/browser/telegram-handlers';
import { TELEGRAM_NEXT_POLL_KEY, telegramRecordAllowed } from '@/infrastructure/browser/telegram-runtime';
import { verifySocialDomScope } from '@/infrastructure/browser/social-dom-scope';
import { telegramConfigPersistedSchema } from '@/infrastructure/messaging';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { DexieCheckpointRepository, DexieCollectionRunRepository, DexieFinancialRecordRepository, DexieSettingsRepository, FinancialCollectorDatabase, RecordPersistenceService, initializeDatabase, closeDatabase } from '@/persistence';

const PEER = '-100123456';
const USERNAME = 'fixturechannel';
const STAMP = '2026-12-30T06:30:00.000Z';
const EXT = 'phase5-fixture';
const SENDER = {id:EXT,url:'chrome-extension://'+EXT+'/sidepanel.html'};
const HTML = '<div class="tgme_widget_message_wrap"><div data-post="FixtureChannel/42"><div class="tgme_widget_message_text">Market fixture post</div><time datetime="2026-12-30T06:29:00Z"></time></div></div>';
class FixtureTokenStore extends TelegramSessionTokenStore {
  override async getToken() { return '123456:synthetic-token'; }
  override async hasToken() { return true; }
}
const dbs: FinancialCollectorDatabase[] = [];
afterEach(async () => {
  for(const db of dbs.splice(0)) { closeDatabase(db); await FinancialCollectorDatabase.delete(db.name); }
});
let seq = 0;
const setup = async () => {
  const db = new FinancialCollectorDatabase('phase5-regression-'+(++seq));
  await initializeDatabase(db); dbs.push(db);
  const tokenStore = new FixtureTokenStore();
  const settings = new DexieSettingsRepository(db);
  const registry = new AuthorizedSocialTargetRegistry();
  const persistence = new RecordPersistenceService({db,hashService:new WebCryptoHashService(),now:()=>STAMP});
  const config = () => settings.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY,telegramConfigPersistedSchema,DEFAULT_TELEGRAM_CONFIG);
  const runRepository=new DexieCollectionRunRepository(db);
  const runRecorder=new SocialCollectionRunRecorder(runRepository,()=>Date.parse(STAMP));
  const ingestor = new BoundedSocialEventIngestor({targetRegistry:registry,persistence,runRecorder,
    authorizeAtCommit:async(record)=>telegramRecordAllowed(await config(),record),
    transactionalAuthorizationCheck:(record)=>async()=>telegramRecordAllowed(await config(),record)
  });
  let peerId = Number(PEER);
  let now = Date.parse(STAMP);
  let canFetch = true;
  let scheduleReconciles = 0;
  const domScanRequests: string[][] = [];
  const botFetch = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const result = url.pathname.endsWith('/getChat')
      ? {id:peerId,type:'channel',username:USERNAME,title:'Fixture'}
      : [{update_id:1,channel_post:{message_id:42,date:Date.parse('2026-12-30T06:29:00.000Z')/1000,chat:{id:Number(PEER),type:'channel',title:'Fixture'},text:'Market fixture post'}}];
    return new Response(JSON.stringify({ok:true,result}));
  });
  const publicFetch = vi.fn<typeof fetch>(async()=>new Response(HTML));
  const client = new TelegramBotClient({tokenProvider:tokenStore,fetchImpl:botFetch});
  const adapter = new TelegramSourceAdapter({client,targetRegistry:registry,ingestor,checkpointRepository:new DexieCheckpointRepository(db),now:()=>now});
  const handler = createTelegramMessageHandler({extensionId:EXT,tokenStore,client,adapter,targetRegistry:registry,settingsRepository:settings,recordRepository:new DexieFinancialRecordRepository(db),ensureDatabaseReady:()=>initializeDatabase(db),ingestor,runRecorder,runRepository,publicFetch,hasHostPermission:async()=>canFetch,reconcileSchedule:async()=>{scheduleReconciles+=1;},requestImmediateDomCollection:async(ids)=>{domScanRequests.push([...ids]);},now:()=>now});
  const add = (method:'official-api'|'dom'|'public-preview', id=method==='public-preview'?'@'+USERNAME:PEER) => handler({type:'telegram.upsert_target',payload:{containerId:id,containerType:'channel',displayName:'Fixture',enabled:true,preferredMethod:method}},SENDER);
  const run = () => handler({type:'telegram.run_now'},SENDER);
  return {db,handler,settings,registry,persistence,ingestor,botFetch,publicFetch,add,run,config,setPeer:(id:number)=>{peerId=id;},advance:()=>{now+=60_001;},denyHost:()=>{canFetch=false;},scheduleReconciles:()=>scheduleReconciles,domScanRequests:()=>domScanRequests,now:()=>now};
};
const webRecord = () => { const record = normalizeTelegramWebItem({externalId:'42',webChatId:PEER,containerName:'Fixture',chatType:'channel',text:'Market fixture post',publishedAt:'2026-12-30T06:29:00.000Z',updatedAt:null,replyToMessageId:null,hasMedia:false,isEdited:false,sourceUrl:'https://web.telegram.org/a/#'+PEER+'?msg=42'},{collectedAt:STAMP,selectorProfile:'fixture'})!; return {...record,metadata:{...record.metadata,domBodyVersion:2,domListKey:PEER+'_-1_thread',domElementId:'message-42'}}; };

describe('Phase 5 runtime integration',()=>{
  it('requests an immediate DOM scan when an approved Web target is added',async()=>{
    const s=await setup();
    await s.add('dom');
    expect(s.domScanRequests()).toEqual([[PEER]]);
  });

  it('moves a re-enabled eligible Bot target to immediate polling without changing the stored opt-out on reload',async()=>{
    const s=await setup();
    await s.add('official-api');
    await s.add('dom','-100999');
    await s.settings.set(TELEGRAM_NEXT_POLL_KEY,s.now()+120_000);
    await s.handler({type:'telegram.set_enabled',payload:{enabled:false}},SENDER);
    expect((await s.config()).enabled).toBe(false);
    const beforeReenable=s.scheduleReconciles();
    await s.handler({type:'telegram.set_enabled',payload:{enabled:true}},SENDER);
    expect((await s.config()).enabled).toBe(true);
    expect(await s.handler.nextRunAt()).toBe(s.now());
    expect(s.scheduleReconciles()).toBe(beforeReenable+1);
    expect(s.domScanRequests()).toEqual([['-100999'], ['-100999']]);
  });

  it('deduplicates the same peer/message through real Bot, Web and verified Public ingestion',async()=>{
    const s = await setup();
    await s.add('official-api');
    expect(await s.run()).toMatchObject({ok:true,data:{insertedCount:1}});
    await s.add('dom');
    expect((await s.ingestor.ingest([webRecord()],'telegram','dom',STAMP)).failedCount).toBe(0);
    expect(await s.add('public-preview')).toMatchObject({ok:true,data:{targets:[{containerId:PEER,preferredMethod:'public-preview'}]}});
    expect(await s.run()).toMatchObject({ok:true,data:{receivedCount:1,acceptedCount:1,insertedCount:0,failedCount:0}});
    expect(await s.db.records.count()).toBe(1);
    const runs=await s.db.collectionRuns.toArray();
    expect(runs).toHaveLength(3);
    expect(runs.reduce((sum,run)=>sum+run.metrics.insertedCount,0)).toBe(1);
    expect(runs.filter((run)=>run.scopeId==='telegram-poll')).toHaveLength(2);
    const rows=await s.db.records.toArray();
    expect(rows[0]?.externalId).toBe('42');
    expect(s.publicFetch).toHaveBeenCalledWith('https://t.me/s/'+USERNAME,expect.objectContaining({redirect:'error'}));
  });
  it('uses a persisted due time and shared alarm even when other sources are disabled',async()=>{
    const s=await setup();
    await s.add('public-preview');
    const scheduled=vi.fn(async(_when:number)=>{});
    const scheduler=new CollectionScheduler({alarmScheduler:{scheduleAt:scheduled,clear:async()=>{}},listStates:async()=>[],defaultPollingIntervalMs:60_000,now:()=>Date.parse(STAMP),additionalNextRunAt:s.handler.nextRunAt});
    expect(await scheduler.reconcile(true)).not.toBeNull();
    expect(scheduled).toHaveBeenCalledTimes(1);
    await s.handler.runScheduled(); await s.handler.runScheduled();
    expect(s.publicFetch).toHaveBeenCalledTimes(1);
    s.advance(); await s.handler.runScheduled();
    expect(s.publicFetch).toHaveBeenCalledTimes(2);
    expect(await s.db.records.count()).toBe(1);
  });
  it('automatically polls approved bot target on scheduled run',async()=>{
    const s=await setup(); await s.add('official-api'); await s.handler.runScheduled();
    expect(s.botFetch).toHaveBeenCalledTimes(1);
    expect(await s.db.records.count()).toBe(1);
  });
  it('does not collect targets after global pause, source disable, or host permission loss',async()=>{
    const s=await setup(); await s.add('public-preview');
    await s.settings.set(COLLECTION_DESIRED_STATE_KEY,'paused'); await s.handler.runScheduled();
    await s.settings.set(COLLECTION_DESIRED_STATE_KEY,'running');
    await s.handler({type:'telegram.set_enabled',payload:{enabled:false}},SENDER); await s.handler.runScheduled();
    await s.handler({type:'telegram.set_enabled',payload:{enabled:true}},SENDER); s.denyHost(); await s.handler.runScheduled();
    expect(s.publicFetch).not.toHaveBeenCalled(); expect(await s.db.records.count()).toBe(0);
  });
  it('refuses an alias mapped to a different peer after configuration',async()=>{
    const s=await setup(); await s.add('public-preview'); s.setPeer(-100999999);
    expect(await s.run()).toMatchObject({ok:true,data:{failedCount:1,insertedCount:0}});
    expect(s.publicFetch).not.toHaveBeenCalled(); expect(await s.db.records.count()).toBe(0);
  });
  it('does not persist after permission revoked during preview fetch',async()=>{
    const s=await setup(); await s.add('public-preview');
    s.publicFetch.mockImplementationOnce(async()=>{
      await s.handler({type:'telegram.remove_target',payload:{containerId:PEER}},SENDER);
      return new Response(HTML);
    });
    await s.run();
    expect(await s.db.records.count()).toBe(0); expect(await s.db.outbox.count()).toBe(0);
    expect((await s.config()).targets).toHaveLength(0);
  });
  it('honors Retry-After during scheduled and manual runs',async()=>{
    const s=await setup(); await s.add('public-preview');
    s.publicFetch.mockImplementationOnce(async()=>new Response('',{status:429,headers:{'Retry-After':'120'}}));
    expect(await s.run()).toMatchObject({ok:true,data:{failedCount:1}});
    expect(await s.run()).toMatchObject({ok:false,error:{code:'TELEGRAM_RATE_LIMITED'}});
    s.advance(); await s.handler.runScheduled();
    expect(s.publicFetch).toHaveBeenCalledTimes(1);
    s.advance(); await s.handler.runScheduled();
    expect(s.publicFetch).toHaveBeenCalledTimes(2);
  });
  it('honors global method selection without changing target permissions',async()=>{
    const s=await setup(); await s.add('public-preview');
    await s.handler({type:'telegram.set_method',payload:{methodPreference:'dom'}},SENDER);
    expect(await s.handler.nextRunAt()).toBeNull();
    expect(await s.run()).toMatchObject({ok:false,error:{code:'SCOPE_NOT_ALLOWED'}});
    expect(s.publicFetch).not.toHaveBeenCalled();
  });
  it('blocks another peer URL and missing URL in Telegram Web events',()=>{
    const pageUrl='https://web.telegram.org/a/#'+PEER; const event=webRecord();
    const sender={id:EXT,url:pageUrl,tab:{id:1}};
    const payload={source:'telegram' as const,containerId:PEER,pageUrl,events:[event]};
    expect(verifySocialDomScope(payload,sender,EXT)).not.toBeNull();
    expect(verifySocialDomScope({...payload,events:[{...event,sourceUrl:'https://web.telegram.org/a/#-100999999?msg=42'}]},sender,EXT)).toBeNull();
    expect(verifySocialDomScope({...payload,events:[{...event,sourceUrl:null}]},sender,EXT)).toBeNull();
  });
});
