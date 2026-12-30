import { selectTelegramWebConversationItems, selectVerifiedTelegramThreadItems } from '@/collectors/adapters/telegram';
import { telegramAutoDiscussionBeginResponseSchema } from '../messaging/social-events';

const MIN_INTERVAL_MS=60_000;
const RECHECK_MS=300_000;
const IDLE_MS=10_000;

interface Candidate { readonly postId:string; readonly count:number; readonly button:Element; }
interface Visit { readonly count:number; readonly at:number; readonly complete:boolean; }

export const selectTelegramCommentCandidates=(document:Document,peerId:string):Candidate[]=>{
  const candidates:Candidate[]=[];
  const items=selectTelegramWebConversationItems(document,peerId);
  const ids=new Map<string,number>();
  for(const item of items){const id=item.getAttribute('data-message-id')??'';ids.set(id,(ids.get(id)??0)+1);}
  for(const item of items){
    const postId=item.getAttribute('data-message-id')??'';
    const buttons=Array.from(item.querySelectorAll('.CommentButton[data-cnt]')).filter(button=>button.closest('div.message-list-item')===item&&!button.closest('.Reply,.reply,.message-reply,.WebPage,.web-page'));
    const button=buttons[0];
    const raw=button?.getAttribute('data-cnt')??'';
    if(ids.get(postId)!==1||buttons.length!==1||!button||!/^\d+$/.test(raw)||button.getAttribute('aria-disabled')==='true')continue;
    const count=Number(raw);
    if(!Number.isSafeInteger(count)||count<=0)continue;
    candidates.push({postId,count,button});
  }
  return candidates.sort((a,b)=>b.postId.length-a.postId.length||b.postId.localeCompare(a.postId));
};

export const chooseTelegramCommentCandidate=(candidates:readonly Candidate[],visits:ReadonlyMap<string,Visit>,now:number):Candidate|null=>{
  const due=candidates.filter(c=>{
    const previous=visits.get(c.postId);
    return !previous||previous.count!==c.count||now-previous.at>=(previous.complete?RECHECK_MS:MIN_INTERVAL_MS);
  });
  due.sort((a,b)=>{
    const left=visits.get(a.postId),right=visits.get(b.postId);
    return (left?.at??0)-(right?.at??0);
  });
  return due[0]??null;
};

export const readTelegramDiscussionRoute=(href:string):{peerId:string;threadId:string;key:string}|null=>{
  try{
    const url=new URL(href);
    if(url.origin!=='https://web.telegram.org'||url.pathname!=='/a/'||url.username||url.password)return null;
    const match=/^#(-[1-9]\d*)_([1-9]\d*)(?:\?[^#]*)?$/.exec(url.hash);
    return match?.[1]&&match[2]?{peerId:match[1],threadId:match[2],key:match[1]+'_'+match[2]}:null;
  }catch{return null;}
};

const delay=(ms:number):Promise<void>=>new Promise(resolve=>setTimeout(resolve,ms));

interface WalkerDeps {
  readonly request:(message:unknown)=>Promise<unknown>;
  readonly collect:()=>Promise<boolean>;
  readonly isPersisted:(scopeId:string,messageId:string)=>boolean;
  readonly schedule:()=>void;
  readonly canStart:()=>boolean;
}

export class TelegramAutoCommentWalker {
  private readonly visits=new Map<string,Map<string,Visit>>();
  private active=false;
  private lastStart=0;
  private lastInput=0;
  private inputVersion=0;
  constructor(private readonly deps:WalkerDeps){}
  noteUserInput(event:Event):void{
    if(event.isTrusted){this.lastInput=Date.now();this.inputVersion++;}
  }

  async run(peerId:string):Promise<void>{
    const start=Date.now();
    if(this.active||start-this.lastStart<MIN_INTERVAL_MS||start-this.lastInput<IDLE_MS||!this.deps.canStart())return;
    const originalUrl=window.location.href;
    if(!originalUrl.startsWith('https://web.telegram.org/a/#'+peerId)||!new RegExp('^#'+peerId+'(?:\\?[^#]*)?$').test(window.location.hash))return;
    const visits=this.visits.get(peerId)??new Map<string,Visit>();
    this.visits.set(peerId,visits);
    const candidate=chooseTelegramCommentCandidate(selectTelegramCommentCandidates(document,peerId),visits,start);
    if(!candidate)return;
    this.active=true;
    this.lastStart=start;
    const version=this.inputVersion;
    const intact=()=>version===this.inputVersion;
    let opened:ReturnType<typeof readTelegramDiscussionRoute>=null;
    let complete=false;
    try{
      const begin=telegramAutoDiscussionBeginResponseSchema.safeParse(await this.deps.request({type:'social.telegram_auto_begin',pageUrl:originalUrl,postId:candidate.postId}));
      if(!begin.success||!intact()||window.location.href!==originalUrl||!candidate.button.isConnected||
        !selectTelegramCommentCandidates(document,peerId).some(c=>c.postId===candidate.postId&&c.button===candidate.button))return;
      if(!(candidate.button instanceof HTMLElement))return;
      const historyLength=window.history.length;
      candidate.button.click();
      for(let attempt=0;attempt<40&&intact();attempt++){
        const route=readTelegramDiscussionRoute(window.location.href);
        if(route){
          if(route.peerId===peerId||(opened&&opened.key!==route.key))return;
          opened=route;
          const lists=Array.from(document.querySelectorAll('.MessageList[data-list-key]')).filter(list=>list.getAttribute('data-list-key')===route.key+'_thread');
          if(lists.length===1&&selectVerifiedTelegramThreadItems(document,route.peerId,route.threadId).length>0)break;
        }else if(window.location.href!==originalUrl)return;
        await delay(300);
      }
      if(!opened||!intact())return;
      const thread=opened;
      const sameThread=()=>intact()&&readTelegramDiscussionRoute(window.location.href)?.key===thread.key;
      if(!sameThread()||selectVerifiedTelegramThreadItems(document,thread.peerId,thread.threadId).length===0)return;
      const finish=await this.deps.request({type:'social.telegram_auto_finish',pageUrl:window.location.href,token:begin.data.token,listKey:thread.key+'_thread'});
      if(!finish||typeof finish!=='object'||!('ok' in finish)||finish.ok!==true||!sameThread())return;
      const observed=new Set<string>();
      for(let page=0;page<6&&sameThread();page++){
        const nodes=selectVerifiedTelegramThreadItems(document,thread.peerId,thread.threadId);
        let persisted=false;
        for(let batch=0;batch<8&&sameThread();batch++){
          persisted=await this.deps.collect();
          if(persisted)break;
          await delay(350);
        }
        if(!persisted||!sameThread())break;
        for(const item of nodes){const id=item.getAttribute('data-message-id');if(id&&this.deps.isPersisted(thread.key,id))observed.add(id);}
        if(observed.size>=candidate.count){complete=true;break;}
        const first=nodes[0];
        if(!(first instanceof HTMLElement))break;
        first.scrollIntoView({block:'start',behavior:'instant'});
        const list=first.closest('.MessageList[data-list-key]');
        if(!(list instanceof HTMLElement)||list.getAttribute('data-list-key')!==thread.key+'_thread')break;
        list.scrollTop=Math.max(0,list.scrollTop-list.clientHeight);
        await delay(1000);
      }
      if(sameThread()){
        if(window.history.length>historyLength){window.history.back();await delay(500);}
        if(sameThread())window.location.hash=new URL(originalUrl).hash;
      }
    }catch{
      complete=false;
    }finally{
      if(opened&&intact()&&readTelegramDiscussionRoute(window.location.href)?.key===opened.key){
        window.location.hash=new URL(originalUrl).hash;
      }
      visits.set(candidate.postId,{at:Date.now(),count:candidate.count,complete});
      while(visits.size>500){const first=visits.keys().next().value;if(first===undefined)break;visits.delete(first);}
      while(this.visits.size>20){const first=this.visits.keys().next().value;if(first===undefined)break;this.visits.delete(first);}
      this.active=false;
      this.deps.schedule();
    }
  }
}
