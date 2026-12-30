import type { AuthorizedSocialTarget, SocialRecord, SocialSourceId } from '@/core/contracts';
import { matchesTelegramWebMessage } from '@/core/contracts/telegram-provenance';
import { matchesFacebookPermalinkScope, resolveFacebookScope } from '@/collectors/adapters/facebook';
import { parseFacebookPermalinkIdentity } from '@/core/contracts/facebook-provenance';
import { hasZaloDomEvidence } from '@/core/contracts/zalo-provenance';
import type { MessageSenderInfo } from '../messaging';
import type { TelegramDomScope } from '../messaging/social-events';

interface SocialDomScopePayload {
  readonly source: SocialSourceId;
  readonly containerId: string;
  readonly pageUrl: string;
  readonly events: readonly (Pick<SocialRecord, 'source' | 'containerId' | 'collectionMethod' | 'sourceUrl'> & Partial<Pick<SocialRecord,'type'|'externalId'|'rootId'|'parentId'|'metadata'>>)[];
}

interface VerifiedDomScope {
  readonly containerId: string;
  readonly containerType: 'page' | 'group' | 'thread' | null;
}

const parseUrl = (value: string | undefined): URL | null => {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const getCurrentSenderUrl = (sender: MessageSenderInfo): URL | null => {
  const documentUrl = parseUrl(sender.url);
  if (!documentUrl || !sender.tab || (sender.frameId !== undefined && sender.frameId !== 0)) return null;
  const current = sender.tab.url === undefined ? documentUrl : parseUrl(sender.tab.url);
  return current && current.origin === documentUrl.origin && !current.username && !current.password ? current : null;
};

const resolvePageScope = (source: SocialSourceId, url: URL, approvedPageIds:ReadonlySet<string>=new Set()): VerifiedDomScope | null => {
  if (source === 'zalo' && url.origin === 'https://chat.zalo.me') {
    return { containerId: '', containerType: 'group' };
  }
  if (source === 'telegram' && url.origin === 'https://web.telegram.org') {
    const containerId = (/^#(-[1-9]\d*)(?:\?[^#]*)?$/.exec(url.hash)?.[1]);
    return containerId && /^-\d+$/.test(containerId) ? { containerId, containerType: null } : null;
  }
  if (source === 'facebook' && url.origin === 'https://www.facebook.com') {
    const scope = resolveFacebookScope(url.href,approvedPageIds);
    return scope.status === 'verified' ? { containerId: scope.containerId, containerType: scope.containerType } : null;
  }
  return null;
};

const telegramThreadKey = (url: URL): string | null =>
  url.origin === 'https://web.telegram.org' && !url.username && !url.password
    ? /^#(-\d+_[1-9]\d*)(?:\?[^#]*)?$/.exec(url.hash)?.[1] ?? null
    : null;

const matchesTelegramRecordScope = (value: string, containerId: string): boolean => {
  const url = parseUrl(value);
  return url !== null && url.username === '' && url.password === '' &&
    (containerId.includes('_') ? telegramThreadKey(url) === containerId : resolvePageScope('telegram', url)?.containerId === containerId);
};

export const approvedFacebookPageIds=(targets:readonly AuthorizedSocialTarget[]):ReadonlySet<string>=>new Set(targets.filter(t=>t.source==='facebook'&&t.containerType==='page'&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom').map(t=>t.containerId));

export const resolveApprovedFacebookScope=(pageUrl:string,sender:MessageSenderInfo,extensionId:string,targets:readonly AuthorizedSocialTarget[])=>{
  if(sender.id!==extensionId||!sender.tab)return null;
  const actual=getCurrentSenderUrl(sender),claimed=parseUrl(pageUrl);
  if(!actual||!claimed||actual.href!==claimed.href||actual.origin!=='https://www.facebook.com')return null;
  const scope=resolveFacebookScope(actual.href,approvedFacebookPageIds(targets));
  if(scope.status!=='verified')return null;
  const target=targets.find(t=>t.source==='facebook'&&t.containerId===scope.containerId&&t.containerType===scope.containerType&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
  return target ? {...scope,displayName:target.displayName} : null;
};

export const resolveApprovedTelegramScope=(pageUrl:string,sender:MessageSenderInfo,extensionId:string,targets:readonly AuthorizedSocialTarget[]):TelegramDomScope|null=>{
  if(sender.id!==extensionId||!sender.tab)return null;
  const actual=getCurrentSenderUrl(sender),claimed=parseUrl(pageUrl);
  if(!actual||!claimed||actual.href!==claimed.href||actual.origin!=='https://web.telegram.org'||actual.username||actual.password)return null;
  const peer=/^#(-\d+)(?:_\d+)?(?:\?[^#]*)?$/.exec(actual.hash)?.[1];
  const authorized = targets.filter(t=>t.source==='telegram'&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
  const threadKey = telegramThreadKey(actual);
  const thread = authorized.find(t=>t.containerId===threadKey&&t.containerType==='thread');
  if (thread) {
    const parent=authorized.find(t=>t.containerType==='channel'&&t.containerId===thread.parentContainerId);
    if (!thread.parentContainerId || !thread.parentExternalId || !parent) return null;
    return { containerId:thread.containerId,containerType:'thread',parentContainerId:thread.parentContainerId,parentExternalId:thread.parentExternalId,displayName:parent.displayName };
  }
  if (threadKey !== null) return null;
  const target=authorized.find(t=>t.containerId===peer&&(t.containerType==='group'||t.containerType==='channel'));
  return target&&(target.containerType==='group'||target.containerType==='channel')?{containerId:target.containerId,containerType:target.containerType,displayName:target.displayName}:null;
};

export const resolveApprovedZaloScope = (pageUrl:string,containerId:string,sender:MessageSenderInfo,extensionId:string,targets:readonly AuthorizedSocialTarget[]) => {
  if(sender.id!==extensionId || !/^g\d+$/.test(containerId)) return null;
  const actual=getCurrentSenderUrl(sender), claimed=parseUrl(pageUrl);
  if(!actual || !claimed || actual.href!==claimed.href || actual.origin!=='https://chat.zalo.me') return null;
  const target=targets.find(t=>t.source==='zalo'&&t.containerType==='group'&&t.containerId===containerId&&t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
  return target ? {containerId:target.containerId, displayName:target.displayName} : null;
};

const matchesEventIdentity=(event:SocialDomScopePayload['events'][number]):boolean=>{
  if(event.externalId===undefined)return true;
  if(!event.externalId||!event.sourceUrl)return false;
  const url=parseUrl(event.sourceUrl);if(!url)return false;
  if(event.source==='telegram')return matchesTelegramWebMessage(event.containerId,event.externalId,event.sourceUrl);
  if(event.source==='facebook'){
    const identity=parseFacebookPermalinkIdentity(event.sourceUrl);
    if(!identity||identity.containerId!==event.containerId||(identity.replyId??identity.commentId??identity.postId)!==event.externalId)return false;
    const expectedType=identity.commentId?'comment':'post';
    const expectedParent=identity.replyId?'facebook:comment:'+event.containerId+':'+identity.commentId:
      identity.commentId?'facebook:post:'+event.containerId+':'+identity.postId:null;
    return (event.type===undefined||event.type===expectedType)&&
      (event.rootId===undefined||event.rootId===identity.postId)&&
      (event.parentId===undefined||event.parentId===expectedParent)&&
      (!event.metadata||(expectedType==='comment' ? event.metadata['parentPostId']===identity.postId&&
        event.metadata['rootCommentId']===identity.commentId&&event.metadata['replyCommentId']===identity.replyId :
        event.metadata['containerType']===identity.containerType));
  }
  return true;
};

export const verifySocialDomScope = (
  payload: SocialDomScopePayload,
  sender: MessageSenderInfo,
  extensionId: string,
  facebookPageIds:ReadonlySet<string>=new Set(),
): VerifiedDomScope | null => {
  if (sender.id !== extensionId || !sender.tab) return null;
  const senderUrl = getCurrentSenderUrl(sender);
  const pageUrl = parseUrl(payload.pageUrl);
  if (!senderUrl || !pageUrl || (payload.source==='facebook'&&senderUrl.href!==pageUrl.href)) return null;
  const threadScope = payload.source === 'telegram' && payload.containerId.includes('_');
  const actualScope = threadScope && telegramThreadKey(senderUrl) === payload.containerId
    ? { containerId:payload.containerId,containerType:'thread' as const }
    : resolvePageScope(payload.source, senderUrl,facebookPageIds);
  const claimedScope = threadScope && telegramThreadKey(pageUrl) === payload.containerId
    ? { containerId:payload.containerId,containerType:'thread' as const }
    : resolvePageScope(payload.source, pageUrl,facebookPageIds);
  if (payload.source === 'zalo') {
    const validGroupId = /^g\d+$/.test(payload.containerId);
    return validGroupId && actualScope && claimedScope &&
      actualScope.containerType === 'group' && claimedScope.containerType === 'group' &&
      payload.events.length > 0 && payload.events.every((event) =>
        event.source === 'zalo' && event.containerId === payload.containerId &&
        event.collectionMethod === 'dom' && event.sourceUrl === null &&
        (event.type === undefined || event.type === 'message') &&
        (event.externalId === undefined || (event.externalId !== null && event.externalId.trim().length > 0)) &&
        (!event.metadata || hasZaloDomEvidence({externalId:event.externalId??null,metadata:{...event.metadata,containerId:event.containerId}})),
      )
      ? { containerId: payload.containerId, containerType: 'group' }
      : null;
  }
  if (
    !actualScope ||
    !claimedScope ||
    actualScope.containerId !== payload.containerId ||
    claimedScope.containerId !== payload.containerId ||
    actualScope.containerType !== claimedScope.containerType ||
    payload.events.length === 0 ||
    payload.events.some((event) =>
      event.source !== payload.source ||
      event.containerId !== payload.containerId ||
      event.collectionMethod !== 'dom' || !matchesEventIdentity(event) ||
      (payload.source === 'telegram' && (
        event.sourceUrl === null || !matchesTelegramRecordScope(event.sourceUrl, actualScope.containerId)
      )) ||
      (payload.source === 'facebook' && (
        actualScope.containerType === null || actualScope.containerType === 'thread' ||
        event.sourceUrl === null ||
        !matchesFacebookPermalinkScope(event.sourceUrl, actualScope.containerId, actualScope.containerType)
      )),
    )
  ) {
    return null;
  }
  return actualScope;
};
