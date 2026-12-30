import { z } from 'zod';
import type { AuthorizedSocialTarget } from '@/core/contracts';
import { resolveFacebookScope } from '@/collectors/adapters/facebook';
import { COLLECTION_DESIRED_STATE_KEY, DEFAULT_COLLECTION_CONFIG, desiredCollectionStateSchema } from '@/collectors/policies';
import type { SettingsRepository } from '@/persistence';
import { approvedFacebookPageIds } from './social-dom-scope';

export type DomSource='facebook'|'telegram'|'zalo';
export const matchesAuthorizedDomTab=(source:DomSource,url:string,targets:readonly AuthorizedSocialTarget[]):boolean=>{
  try{
    const parsed=new URL(url);
    if(parsed.username||parsed.password)return false;
    if(source==='facebook'){
      if(parsed.origin!=='https://www.facebook.com')return false;
      const scope=resolveFacebookScope(url,approvedFacebookPageIds(targets));
      return scope.status==='verified'&&targets.some(t=>t.source===source&&t.containerId===scope.containerId&&t.containerType===scope.containerType&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
    }
    if(source==='zalo') return parsed.origin==='https://chat.zalo.me'&&targets.some(t=>t.source==='zalo'&&t.containerType==='group'&&/^g\d+$/.test(t.containerId)&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
    if(parsed.origin!=='https://web.telegram.org')return false;
    const peer=/^#(-\d+)(?:_\d+)?(?:\?[^#]*)?$/.exec(parsed.hash)?.[1];
    const thread=/^#(-\d+_[1-9]\d*)(?:\?[^#]*)?$/.exec(parsed.hash)?.[1];
    const permitted=targets.filter(t=>t.source===source&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
    return !!peer&&permitted.some(t=>t.containerType==='thread'
      ? t.containerId===thread&&permitted.some(parent=>parent.containerType==='channel'&&parent.containerId===t.parentContainerId)
      : thread===undefined&&t.containerId===peer&&(t.containerType==='channel'||t.containerType==='group'));
  }catch{return false;}
};

const telegramTabScope=(url:string):string|null=>{
  try{return /^#(-[1-9]\d*(?:_[1-9]\d*)?)(?:\?[^#]*)?$/.exec(new URL(url).hash)?.[1]??null;}catch{return null;}
};
const scanIdsForTab=(source:DomSource,url:string,targets:readonly AuthorizedSocialTarget[]):string[]=>{
  if(source!=='telegram')return targets.map(t=>t.containerId).slice(0,100);
  const scope=telegramTabScope(url);
  return scope&&targets.some(t=>t.containerId===scope)?[scope]:[];
};

interface DomScanDeps{
  readonly settings:SettingsRepository;
  readonly targets:(source:DomSource)=>Promise<readonly AuthorizedSocialTarget[]>;
  readonly permitted:(origin:string)=>Promise<boolean>;
  readonly listTabs:(origin:string)=>Promise<readonly {id?:number|undefined;url?:string|undefined}[]>;
  readonly send:(tabId:number,source:DomSource,containerIds:readonly string[])=>Promise<unknown>;
  readonly now?:()=>number;
}
const origins:Record<DomSource,string>={facebook:'https://www.facebook.com/*',telegram:'https://web.telegram.org/*',zalo:'https://chat.zalo.me/*'};
const sources=['facebook','telegram','zalo'] as const;
export class DomScanCoordinator{
  private readonly now:()=>number;
  private readonly active=new Set<DomSource>();
  constructor(private readonly deps:DomScanDeps){this.now=deps.now??Date.now;}
  private async permittedTargets(source:DomSource):Promise<readonly AuthorizedSocialTarget[]>{
    if(await this.deps.settings.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running')!=='running'||!await this.deps.permitted(origins[source]))return [];
    return (await this.deps.targets(source)).filter(t=>t.source===source&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
  }
  private key(source:DomSource):string{return 'social.dom.next_scan.'+source;}
  async nextRunAt():Promise<number|null>{
    const due=await Promise.all(sources.map(async source=>(await this.permittedTargets(source)).length?this.deps.settings.getOrDefault(this.key(source),z.number().nonnegative(),this.now()):null));
    const valid=due.filter((v):v is number=>v!==null);return valid.length?Math.min(...valid):null;
  }
  async runDue(force=false,sourceIds?:readonly string[]):Promise<void>{
    await Promise.allSettled(sources.filter(source=>!sourceIds||sourceIds.includes(source)).map(async source=>{
      if(force||(await this.deps.settings.getOrDefault(this.key(source),z.number().nonnegative(),this.now()))<=this.now())await this.request(source);
    }));
  }
  async requestTab(tabId:number,url:string):Promise<boolean>{
    for(const source of sources){
      const targets=await this.permittedTargets(source);
      if(!matchesAuthorizedDomTab(source,url,targets))continue;
      try{
        const result=await this.deps.send(tabId,source,scanIdsForTab(source,url,targets));
        return result!==null&&typeof result==='object'&&'ok' in result&&result.ok===true;
      }catch{return false;}
    }
    return false;
  }
  async request(source:DomSource,allowedIds?:readonly string[]):Promise<number>{
    if(this.active.has(source))return 0;
    this.active.add(source);
    try{
      const allTargets=await this.permittedTargets(source);
      const targets=allTargets.filter(t=>!allowedIds||allowedIds.includes(t.containerId));
      if(!targets.length)return 0;
      const matches=source==='telegram' ? allTargets.filter(t=>targets.some(allowed=>allowed.containerId===t.containerId||allowed.containerType==='thread'&&allowed.parentContainerId===t.containerId)) : targets;
      await this.deps.settings.set(this.key(source),this.now()+DEFAULT_COLLECTION_CONFIG.defaultPollingIntervalMs);
      const tabs=(await this.deps.listTabs(origins[source])).filter(t=>t.id!==undefined&&t.url&&matchesAuthorizedDomTab(source,t.url,matches));
      const results=await Promise.allSettled(tabs.flatMap(tab=>{
        if(tab.id===undefined||!tab.url)return [];
        const ids=scanIdsForTab(source,tab.url,targets);
        return ids.length?[this.deps.send(tab.id,source,ids)]:[];
      }));
      return results.filter(r=>r.status==='fulfilled'&&r.value!==null&&typeof r.value==='object'&&'ok' in r.value&&r.value.ok===true).length;
    }finally{this.active.delete(source);}
  }
}
