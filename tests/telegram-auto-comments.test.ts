import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import type { AuthorizedSocialTarget } from '@/core/contracts';
import { normalizeTelegramWebItem } from '@/collectors/adapters/telegram';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor } from '@/collectors/social';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { TelegramAutoDiscussionAuthorization, withAutoDiscussionTargets } from '@/infrastructure/browser/telegram-auto-discussion';
import { chooseTelegramCommentCandidate, readTelegramDiscussionRoute, selectTelegramCommentCandidates, TelegramAutoCommentWalker } from '@/infrastructure/browser/telegram-auto-comment-walker';
import { DEFAULT_TELEGRAM_CONFIG } from '@/infrastructure/browser/telegram-handlers';
import { telegramAuthorizedTargets, telegramRecordAllowed } from '@/infrastructure/browser/telegram-runtime';
import { resolveApprovedTelegramScope,verifySocialDomScope } from '@/infrastructure/browser/social-dom-scope';
import { DomScanCoordinator } from '@/infrastructure/browser/dom-scan-coordinator';
import { telegramAutoDiscussionRequestSchema } from '@/infrastructure/messaging/social-events';
import { telegramConfigPersistedSchema, type TelegramConfigPersisted } from '@/infrastructure/messaging';
import { closeDatabase, DexieFinancialRecordRepository, DexieSettingsRepository, FinancialCollectorDatabase, initializeDatabase, RecordPersistenceService } from '@/persistence';

const peer='-1001234567890',discussion='-1009876543210_100',other='-1009876543210_101';
const channelUrl='https://web.telegram.org/a/#'+peer,threadUrl='https://web.telegram.org/a/#'+discussion;
const stamp='2026-12-30T10:00:00.000Z',extensionId='fixture-extension';
const channel:AuthorizedSocialTarget={source:'telegram',containerId:peer,containerType:'channel',displayName:'Finance fixture',enabled:true,scopeVerified:true,preferredMethod:'dom',permissionStatus:'authorized',collectionStatus:'ready'};
const sender=(url:string,tabId=7)=>({id:extensionId,frameId:0,url,tab:{id:tabId,url}});
const begin=(postId='42')=>telegramAutoDiscussionRequestSchema.parse({type:'social.telegram_auto_begin',pageUrl:channelUrl,postId});
const finish=(token:string,scope=discussion,listKey=scope+'_thread')=>telegramAutoDiscussionRequestSchema.parse({type:'social.telegram_auto_finish',pageUrl:'https://web.telegram.org/a/#'+scope,token,listKey});
const comment=()=>{
  const record=normalizeTelegramWebItem({externalId:'201',webChatId:'-1009876543210',containerName:'Finance fixture',chatType:'supergroup',isComment:true,threadId:'100',text:'Fixture comment',publishedAt:stamp,updatedAt:null,replyToMessageId:null,hasMedia:false,isEdited:false,sourceUrl:threadUrl+'?msg=201'},{collectedAt:stamp,selectorProfile:'web-a-verified',discussion:{containerId:discussion,parentContainerId:peer,parentExternalId:'42'}});
  if(!record)throw new Error('Missing fixture');
  return {...record,metadata:{...record.metadata,domBodyVersion:2,domListKey:discussion+'_thread',domElementId:'message-201'}};
};
let seq=0;
const dbs:FinancialCollectorDatabase[]=[];
const setup=async()=>{
  const db=new FinancialCollectorDatabase('auto-comments-test-'+(++seq));
  await initializeDatabase(db);dbs.push(db);
  const settings=new DexieSettingsRepository(db);
  let config:TelegramConfigPersisted={...DEFAULT_TELEGRAM_CONFIG,targets:[channel],autoCommentChannels:[peer]};
  let permitted=true,verified=true,now=Date.parse(stamp);
  const engine=()=>new TelegramAutoDiscussionAuthorization({settings,extensionId,loadConfig:async()=>config,isCollectionAllowed:async()=>permitted,hasVerifiedPost:async(id,postId)=>verified&&id===peer&&['42','43'].includes(postId),now:()=>now});
  const authorization=engine();
  const load=()=>withAutoDiscussionTargets(config,settings);
  const start=async(id='42')=>{
    const response=await authorization.handle(begin(id),sender(channelUrl));
    if(!response.ok||!response.token)throw new Error('Begin rejected');
    return response.token;
  };
  return {db,settings,authorization,engine,start,load,setConfig:(value:Partial<TelegramConfigPersisted>)=>{config={...config,...value};},deny:()=>{permitted=false;},unverified:()=>{verified=false;},advance:()=>{now+=31_000;}};
};
afterEach(async()=>{vi.unstubAllGlobals();vi.useRealTimers();for(const db of dbs.splice(0)){closeDatabase(db);await FinancialCollectorDatabase.delete(db.name);}});

describe('Automatic Telegram discussion authorization',()=>{
  it('migrates old configuration with auto comments disabled',()=>{
    const {autoCommentChannels: omitted,...legacy}=DEFAULT_TELEGRAM_CONFIG;
    expect(omitted).toEqual([]);
    expect(telegramConfigPersistedSchema.parse(legacy).autoCommentChannels).toEqual([]);
  });
  it('requires explicit channel opt-in and a verified stored parent post',async()=>{
    const s=await setup();
    s.setConfig({autoCommentChannels:[]});
    expect(await s.authorization.handle(begin(),sender(channelUrl))).toEqual({ok:false});
    s.setConfig({autoCommentChannels:[peer]});s.unverified();
    expect(await s.authorization.handle(begin(),sender(channelUrl))).toEqual({ok:false});
  });
  it('rejects wrong tab, forged frame, full discussion group, and mismatched list',async()=>{
    const s=await setup();
    expect(await s.authorization.handle(begin(),{...sender(channelUrl),frameId:1})).toEqual({ok:false});
    const token=await s.start();
    expect(await s.authorization.handle(finish(token),sender(threadUrl,8))).toEqual({ok:false});
    expect(await s.authorization.handle(finish(token,discussion,other+'_thread'),sender(threadUrl))).toEqual({ok:false});
    expect((await s.load()).targets).toEqual([channel]);
    const next=await s.start();
    expect(await s.authorization.handle(finish(next),sender('https://web.telegram.org/a/#-1009876543210'))).toEqual({ok:false});
    expect((await s.load()).targets).toEqual([channel]);
  });
  it('rejects expired and consumed tokens; persists mapping across worker restart',async()=>{
    const s=await setup();
    const expired=await s.start();s.advance();
    expect(await s.authorization.handle(finish(expired),sender(threadUrl))).toEqual({ok:false});
    const token=await s.start();
    expect(await s.engine().handle(finish(token),sender(threadUrl))).toEqual({ok:true});
    expect(await s.authorization.handle(finish(token),sender(threadUrl))).toEqual({ok:false});
    const config=await s.load();
    expect(resolveApprovedTelegramScope(threadUrl,sender(threadUrl),extensionId,telegramAuthorizedTargets(config))).toMatchObject({containerType:'thread',containerId:discussion,parentContainerId:peer,parentExternalId:'42'});
    expect(resolveApprovedTelegramScope('https://web.telegram.org/a/#-1009876543210',sender('https://web.telegram.org/a/#-1009876543210'),extensionId,telegramAuthorizedTargets(config))).toBeNull();
  });
  it('cannot bind one discussion to the wrong parent or transfer a post to another thread',async()=>{
    const s=await setup(),token=await s.start();
    expect(await s.authorization.handle(finish(token),sender(threadUrl))).toEqual({ok:true});
    const wrongPost=await s.start('43');
    expect(await s.authorization.handle(finish(wrongPost),sender(threadUrl))).toEqual({ok:false});
    const wrongThread=await s.start();
    expect(await s.authorization.handle(finish(wrongThread,other),sender('https://web.telegram.org/a/#'+other))).toEqual({ok:false});
    expect((await s.load()).targets).toHaveLength(2);
  });
  it('revokes automatic scope immediately when disabled and rejects pause during discovery',async()=>{
    const s=await setup(),token=await s.start();
    s.setConfig({autoCommentChannels:[]});
    expect(await s.authorization.handle(finish(token),sender(threadUrl))).toEqual({ok:false});
    s.setConfig({autoCommentChannels:[peer]});
    const next=await s.start();s.deny();
    expect(await s.authorization.handle(finish(next),sender(threadUrl))).toEqual({ok:false});
    expect((await s.load()).targets).toEqual([channel]);
  });
  it('ingests scoped comments idempotently and blocks unrelated parent references and revoked collection',async()=>{
    const s=await setup(),token=await s.start();
    expect(await s.authorization.handle(finish(token),sender(threadUrl))).toEqual({ok:true});
    const registry=new AuthorizedSocialTargetRegistry();
    const config=await s.load();registry.replaceSource('telegram',telegramAuthorizedTargets(config));
    const record=comment();
    expect(verifySocialDomScope({source:'telegram',containerId:discussion,pageUrl:threadUrl,events:[record]},sender(threadUrl),extensionId)).toMatchObject({containerType:'thread'});
    expect(telegramRecordAllowed(config,record)).toBe(true);
    expect(telegramRecordAllowed(config,{...record,rootId:'43',metadata:{...record.metadata,relatedPostId:'43'}})).toBe(false);
    const persistence=new RecordPersistenceService({db:s.db,hashService:new WebCryptoHashService(),now:()=>stamp});
    const ingestor=new BoundedSocialEventIngestor({targetRegistry:registry,persistence,authorizeAtCommit:async(r)=>telegramRecordAllowed(await s.load(),r),transactionalAuthorizationCheck:r=>async()=>telegramRecordAllowed(await s.load(),r)});
    expect(await ingestor.ingest([record],'telegram','dom',stamp,discussion)).toMatchObject({insertedCount:1,failedCount:0});
    expect(await ingestor.ingest([record],'telegram','dom',stamp,discussion)).toMatchObject({insertedCount:0,failedCount:0});
    const repo=new DexieFinancialRecordRepository(s.db);
    expect((await repo.query({sourceId:'telegram',type:'comment',verifiedOnly:true,containerId:peer})).total).toBe(1);
    s.setConfig({autoCommentChannels:[]});
    expect(telegramRecordAllowed(await s.load(),record)).toBe(false);
    s.setConfig({autoCommentChannels:[peer],enabled:false});
    expect(telegramRecordAllowed(await s.load(),record)).toBe(false);
  });
  it('dispatches exact current thread even with more than 100 authorized targets',async()=>{
    const s=await setup();
    const many=Array.from({length:110},(_,i):AuthorizedSocialTarget=>({...channel,containerType:'thread',containerId:'-1009876543210_'+(i+100),parentContainerId:peer,parentExternalId:String(i+42)}));
    const send=vi.fn(async()=>({ok:true}));
    const coordinator=new DomScanCoordinator({settings:s.settings,targets:async()=>[channel,...many],permitted:async()=>true,listTabs:async()=>[{id:7,url:threadUrl}],send});
    expect(await coordinator.request('telegram')).toBe(1);
    expect(send).toHaveBeenCalledWith(7,'telegram',[discussion]);
  });
});

const html=(id:string,count:string)=>'<div class="message-list-item" id="message-'+id+'" data-message-id="'+id+'"><div class="CommentButton" data-cnt="'+count+'">comments</div></div>';
const channelMarkup=(content:string)=>'<div class="MessageList" data-list-key="'+peer+'_-1_thread">'+content+'</div>';
const threadMarkup='<div class="MessageList" data-list-key="'+discussion+'_thread"><div id="message-201" data-message-id="201" class="message-list-item">Comment</div></div>';

describe('Telegram native-comment navigation',()=>{
  it('uses only the owned comment button in an exact channel list, ignores zero/nested/duplicate IDs',()=>{
    const doc=parseHTML(channelMarkup(html('42','3')+html('43','0')+html('44','4')+html('44','4')+'<div class="message-list-item" id="message-45" data-message-id="45"><div class="Reply"><div class="CommentButton" data-cnt="5"></div></div></div>')+channelMarkup('').replace(peer,'-1005555555555')).document;
    expect(selectTelegramCommentCandidates(doc,peer).map(c=>[c.postId,c.count])).toEqual([['42',3]]);
    expect(readTelegramDiscussionRoute(threadUrl)).toEqual({peerId:'-1009876543210',threadId:'100',key:discussion});
    expect(readTelegramDiscussionRoute('https://web.telegram.org/a/#-1009876543210')).toBeNull();
  });
  it('schedules a changed count again, without cycling unchanged posts continuously',()=>{
    const doc=parseHTML(channelMarkup(html('43','4')+html('42','3'))).document;
    const candidates=selectTelegramCommentCandidates(doc,peer),now=1_000_000;
    const visits=new Map([['43',{count:4,at:now-1_000,complete:true}]]);
    expect(chooseTelegramCommentCandidate(candidates,visits,now)?.postId).toBe('42');
    visits.set('42',{count:2,at:now-1000,complete:true});
    expect(chooseTelegramCommentCandidate(candidates,visits,now)?.postId).toBe('42');
    visits.set('42',{count:3,at:now-1000,complete:true});
    expect(chooseTelegramCommentCandidate(candidates,visits,now)).toBeNull();
  });
  it('opens owned button, verifies the native route, collects, and returns to the channel',async()=>{
    const win=parseHTML(channelMarkup(html('42','1')));
    let current=channelUrl;
    const location={get href(){return current;},get hash(){return new URL(current).hash;},set hash(value:string){current='https://web.telegram.org/a/'+value;}};
    vi.stubGlobal('window',{location,history:{length:1}});
    vi.stubGlobal('document',win.document);
    vi.stubGlobal('HTMLElement',win.HTMLElement);
    const button=win.document.querySelector('.CommentButton');
    if(!button)throw new Error('Missing fixture button');
    button.addEventListener('click',()=>{current=threadUrl;win.document.body.innerHTML=threadMarkup;});
    const request=vi.fn(async(message:unknown)=>{
      const parsed=telegramAutoDiscussionRequestSchema.parse(message);
      return parsed.type==='social.telegram_auto_begin'?{ok:true,token:'7e0ae593-b5c3-47f4-b643-345862bd8e50'}:{ok:true};
    });
    const collect=vi.fn(async()=>true);
    const walker=new TelegramAutoCommentWalker({request,collect,isPersisted:()=>true,schedule:()=>{},canStart:()=>true});
    await walker.run(peer);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[0]).toMatchObject({type:'social.telegram_auto_finish',pageUrl:threadUrl,listKey:discussion+'_thread'});
    expect(collect).toHaveBeenCalledTimes(1);
    expect(current).toBe(channelUrl);
  });
});
