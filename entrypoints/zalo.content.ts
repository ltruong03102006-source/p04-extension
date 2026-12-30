import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { socialDomEventAckSchema, socialScanRequestedMessageSchema, zaloScopeResponseSchema, zaloProbeRequestSchema } from '@/infrastructure/messaging/social-events';
import {
  ZALO_SOURCE_ID,
  normalizeZaloDomCandidate,
  resolveActiveZaloConversation,
  resolveZaloMessageViewOwner,
  scanZaloMessageView,
  type ZaloDomElementLike,
  type ZaloDomRootLike,
} from '@/collectors/adapters/zalo';
import type { SocialRecord } from '@/core/contracts';

const DEBOUNCE_MS = 1_500;
const MAX_BATCH_SIZE = 25;

const wrapElement = (el: Element): ZaloDomElementLike => ({
  tagName: el.tagName,
  id: el.id,
  textContent: el.textContent,
  getAttribute: (name: string) => el.getAttribute(name),
  querySelector: (selector: string) => {
    const found = el.querySelector(selector);
    return found ? wrapElement(found) : null;
  },
  querySelectorAll: (selector: string) =>
    Array.from(el.querySelectorAll(selector)).map(wrapElement),
  closest: (selector: string) => {
    const found = el.closest(selector);
    return found ? wrapElement(found) : null;
  },
});

const wrapRoot = (doc: Document): ZaloDomRootLike => ({
  querySelector: (selector: string) => {
    const found = doc.querySelector(selector);
    return found ? wrapElement(found) : null;
  },
  querySelectorAll: (selector: string) =>
    Array.from(doc.querySelectorAll(selector)).map(wrapElement),
});

export default defineContentScript({
  matches: ['https://chat.zalo.me/*'],
  runAt: 'document_idle',
  main() {
    const seen = new Map<string,string>();
    let lastGroupId: string | null = null;
    let debounceTimer: number | null = null;
    let active = true;
    let inFlight = false;
    let pending = false;

    const activeGroupId = (): string | null => {
      const root=wrapRoot(document);
      const groupId=resolveActiveZaloConversation(root).conversationId;
      return groupId && /^g\d+$/.test(groupId) && resolveZaloMessageViewOwner(root)===groupId?groupId:null;
    };
    const fingerprint = (record:SocialRecord): string => JSON.stringify([record.containerName,record.content,record.publishedAt,record.updatedAt]);

    const flush = async (allowedIds?:ReadonlySet<string>): Promise<void> => {
      if (!active) return;
      if (inFlight) { pending=true; return; }
      inFlight=true;
      try {
        const groupId=activeGroupId();
        if(!groupId || !/^g\d+$/.test(groupId) || (allowedIds && !allowedIds.has(groupId))) return;
        const pageUrl=window.location.href;
        const approved=zaloScopeResponseSchema.safeParse(await browser.runtime.sendMessage({type:'social.zalo_scope',pageUrl,containerId:groupId}));
        if(!active || !approved.success || approved.data.scope.containerId!==groupId || groupId!==activeGroupId() || pageUrl!==window.location.href) return;
        const collectedAt=new Date().toISOString();
        const scan=scanZaloMessageView(wrapRoot(document),100,collectedAt);
        if(scan.groupId!==groupId || scan.conversationType!=='group' || !scan.isGroupVerified || !scan.persistenceAllowed) return;
        if(lastGroupId!==groupId){seen.clear();lastGroupId=groupId;}
        const events:SocialRecord[]=[];
        let remaining=false;
        for(const candidate of [...scan.candidates].reverse()){
          const record=normalizeZaloDomCandidate(candidate,groupId,approved.data.scope.displayName,collectedAt);
          if(!record || seen.get(record.id)===fingerprint(record)) continue;
          if(events.length>=MAX_BATCH_SIZE){remaining=true;break;}
          events.push(record);
        }
        if(!events.length || groupId!==activeGroupId() || pageUrl!==window.location.href) return;
        const ack:unknown=await browser.runtime.sendMessage({
          type:'social.dom_events',payload:{source:ZALO_SOURCE_ID,containerId:groupId,pageUrl,capturedAt:collectedAt,events},
        });
        const counts=ack!==null&&typeof ack==='object'&&'ok' in ack&&ack.ok===true&&'data' in ack
          ? socialDomEventAckSchema.safeParse(ack.data):null;
        if(counts?.success&&counts.data.receivedCount===events.length&&counts.data.failedCount===0&&
            counts.data.insertedCount+counts.data.updatedCount+counts.data.unchangedCount===events.length&&
            counts.data.rejectedCount===0&&counts.data.quarantinedCount===0&&active&&groupId===activeGroupId()){
          for(const event of events) seen.set(event.id,fingerprint(event));
          while(seen.size>1000){const first=seen.keys().next().value;if(first===undefined)break;seen.delete(first);}
          if(remaining&&seen.size<1000) pending=true;
        }
      }catch{return;}finally{
        inFlight=false;
        if(pending&&active){pending=false;scheduleScan();}
      }
    };

    const scheduleScan=():void=>{
      if(!active || debounceTimer!==null) return;
      debounceTimer=window.setTimeout(()=>{debounceTimer=null;void flush();},DEBOUNCE_MS);
    };
    const onScanMessage=(message:unknown,sender:{id?:string|undefined},sendResponse:(response:unknown)=>void):false=>{
      if(sender.id===browser.runtime.id&&zaloProbeRequestSchema.safeParse(message).success){
        const containerId=resolveActiveZaloConversation(wrapRoot(document)).conversationId;
        sendResponse(containerId&&/^g\d+$/.test(containerId)?{ok:true,containerId}:{ok:false});
        return false;
      }
      const parsed=socialScanRequestedMessageSchema.safeParse(message);
      if(!parsed.success||sender.id!==browser.runtime.id||parsed.data.source!=='zalo')return false;
      void flush(new Set(parsed.data.containerIds));
      sendResponse({ok:true});
      return false;
    };
    browser.runtime.onMessage.addListener(onScanMessage);
    const observer=new MutationObserver(scheduleScan);
    if(document.body) observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','id','anim-data-id','data-conversation-id','data-thread-id','data-group-id','data-chat-id']});
    window.addEventListener('focus',scheduleScan);
    window.addEventListener('scroll',scheduleScan,true);
    document.addEventListener('visibilitychange',scheduleScan);
    window.addEventListener('pageshow',scheduleScan);
    window.addEventListener('pagehide',(event)=>{
      if(event.persisted)return;
      active=false;
      if(debounceTimer!==null)window.clearTimeout(debounceTimer);
      debounceTimer=null;
      observer.disconnect();
      browser.runtime.onMessage.removeListener(onScanMessage);
      window.removeEventListener('pageshow',scheduleScan);
      window.removeEventListener('focus',scheduleScan);
      window.removeEventListener('scroll',scheduleScan,true);
      document.removeEventListener('visibilitychange',scheduleScan);
    });
    scheduleScan();
  },
});
