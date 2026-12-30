import { z } from 'zod';
import type { AuthorizedSocialTarget } from '@/core/contracts';
import type { SettingsRepository } from '@/persistence';
import type { MessageSenderInfo, TelegramConfigPersisted } from '../messaging';
import { resolveApprovedTelegramScope } from './social-dom-scope';
import { telegramAuthorizedTargets } from './telegram-runtime';
import { telegramAutoDiscussionRequestSchema } from '../messaging/social-events';

const MAPPINGS_KEY='telegram.auto_discussions';
const mappingSchema=z.object({
  containerId:z.string().regex(/^-[1-9]\d*_[1-9]\d*$/),
  parentContainerId:z.string().regex(/^-[1-9]\d*$/),
  parentExternalId:z.string().regex(/^[1-9]\d*$/),
}).strict();
const pendingSchema=z.object({
  token:z.string().uuid(),
  parentContainerId:z.string().regex(/^-[1-9]\d*$/),
  parentExternalId:z.string().regex(/^[1-9]\d*$/),
  expiresAt:z.number(),
}).strict();
const mappingsSchema=z.array(mappingSchema);
const pendingKey=(tabId:number)=>'telegram.auto_pending.'+tabId;
type Mapping=z.infer<typeof mappingSchema>;
type Request=z.infer<typeof telegramAutoDiscussionRequestSchema>;

export const getAutoCommentChannel=(config:TelegramConfigPersisted,id:string):AuthorizedSocialTarget|null=>
  (config.autoCommentChannels??[]).includes(id)?telegramAuthorizedTargets(config).find(t=>t.containerId===id&&t.containerType==='channel'&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom')??null:null;

export const withAutoDiscussionTargets=async(config:TelegramConfigPersisted,settings:SettingsRepository):Promise<TelegramConfigPersisted>=>{
  if(!config.enabled||!config.autoCommentChannels?.length)return config;
  const mappings=await settings.getOrDefault(MAPPINGS_KEY,mappingsSchema,[]);
  const derived=mappings.flatMap((mapping):AuthorizedSocialTarget[]=>{
    const parent=getAutoCommentChannel(config,mapping.parentContainerId);
    if(!parent||config.targets.some(t=>t.containerId===mapping.containerId))return [];
    return [{source:'telegram',containerType:'thread',displayName:parent.displayName,enabled:true,scopeVerified:true,permissionStatus:'authorized',preferredMethod:'dom',collectionStatus:'ready',...mapping}];
  });
  return {...config,targets:[...config.targets,...derived]};
};

interface Deps {
  readonly settings:SettingsRepository;
  readonly extensionId:string;
  readonly loadConfig:()=>Promise<TelegramConfigPersisted>;
  readonly isCollectionAllowed:()=>Promise<boolean>;
  readonly hasVerifiedPost:(channelId:string,postId:string)=>Promise<boolean>;
  readonly now?:()=>number;
}

export class TelegramAutoDiscussionAuthorization {
  private queue:Promise<unknown>=Promise.resolve();
  private readonly now:()=>number;
  constructor(private readonly deps:Deps){this.now=deps.now??Date.now;}

  handle(request:Request,sender:MessageSenderInfo):Promise<{ok:false}|{ok:true;token?:string}>{
    const result=this.queue.then(()=>this.process(request,sender));
    this.queue=result.catch(()=>null);
    return result.catch(()=>({ok:false}));
  }

  private async process(request:Request,sender:MessageSenderInfo):Promise<{ok:false}|{ok:true;token?:string}>{
    const tabId=sender.tab?.id;
    if(sender.id!==this.deps.extensionId||tabId===undefined||sender.frameId!==0||
      !sender.url||new URL(sender.url).origin!=='https://web.telegram.org'||sender.tab?.url!==request.pageUrl||
      !await this.deps.isCollectionAllowed())return {ok:false};
    const url=new URL(request.pageUrl);
    if(url.origin!=='https://web.telegram.org'||url.pathname!=='/a/'||url.username||url.password)return {ok:false};
    const config=await this.deps.loadConfig();
    const key=pendingKey(tabId);
    if(request.type==='social.telegram_auto_begin'){
      const scope=resolveApprovedTelegramScope(request.pageUrl,sender,this.deps.extensionId,telegramAuthorizedTargets(config));
      if(scope?.containerType!=='channel'||!getAutoCommentChannel(config,scope.containerId)||
        !await this.deps.hasVerifiedPost(scope.containerId,request.postId))return {ok:false};
      const token=crypto.randomUUID();
      await this.deps.settings.set(key,{token,parentContainerId:scope.containerId,parentExternalId:request.postId,expiresAt:this.now()+30_000});
      return {ok:true,token};
    }
    const pending=await this.deps.settings.get(key,pendingSchema.nullable());
    if(!pending||pending.token!==request.token)return {ok:false};
    await this.deps.settings.set(key,null);
    if(pending.expiresAt<this.now()||!getAutoCommentChannel(config,pending.parentContainerId))return {ok:false};
    const scope=/^#(-[1-9]\d*_[1-9]\d*)(?:\?[^#]*)?$/.exec(url.hash)?.[1];
    if(!scope||request.listKey!==scope+'_thread'||scope.startsWith(pending.parentContainerId+'_'))return {ok:false};
    const mapping:Mapping={containerId:scope,parentContainerId:pending.parentContainerId,parentExternalId:pending.parentExternalId};
    const manual=config.targets.find(t=>t.containerId===scope);
    if(manual && (manual.containerType!=='thread'||manual.parentContainerId!==mapping.parentContainerId||manual.parentExternalId!==mapping.parentExternalId||!manual.enabled||!manual.scopeVerified||manual.permissionStatus!=='authorized'||manual.preferredMethod!=='dom'))return {ok:false};
    const mappings=await this.deps.settings.getOrDefault(MAPPINGS_KEY,mappingsSchema,[]);
    if(mappings.some(m=>(m.containerId===scope&&(m.parentContainerId!==mapping.parentContainerId||m.parentExternalId!==mapping.parentExternalId))||
      (m.parentContainerId===mapping.parentContainerId&&m.parentExternalId===mapping.parentExternalId&&m.containerId!==scope)))return {ok:false};
    if(!manual&&!mappings.some(m=>m.containerId===scope)){
      await this.deps.settings.set(MAPPINGS_KEY,[...mappings.slice(-1999),mapping]);
    }
    return {ok:true};
  }
}
