import { financialRecordSchema, isVerifiedDeliveryRecord, socialSourceIdSchema, socialRecordTypeSchema, type FinancialRecord } from '@/core/contracts';
import { matchesFacebookPermalinkScope, resolveFacebookScope } from '@/collectors/adapters/facebook';
import { inspectSocialContent, isSocialUiLabel, hasSensitiveKey, visibleText } from '@/collectors/social/social-quality-gate';
import type { RecordEntity } from '@/persistence/entities/entities';
import type { AuditClassification } from './audit-contracts';

export interface RecordAssessment {
  readonly recordId:string;
  readonly sourceId:string;
  classification:AuditClassification;
  readonly reasons:string[];
  readonly identityKeys:readonly string[];
}
const strength:Record<AuditClassification,number>={verified:0,'needs-review':1,invalid:2,unauthorized:3};
export const addAssessmentReason=(assessment:RecordAssessment,classification:AuditClassification,reason:string):void=>{
  if(strength[classification]>strength[assessment.classification]) assessment.classification=classification;
  if(!assessment.reasons.includes(reason)) assessment.reasons.push(reason);
};
const text=(value:unknown):string|null=>typeof value==='string'&&visibleText(value).length>0?visibleText(value):null;
const safeUrl=(value:string):URL|null=>{
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url:null;}catch{return null;}
};
const allowedHost=(host:string,domain:string):boolean=>host===domain||host.endsWith('.'+domain);
const domains:Readonly<Record<string,readonly string[]>>={
  cafef:['cafef.vn'],fireant:['fireant.vn'], '24hmoney':['24hmoney.vn'],vietstock:['vietstock.vn'],facebook:['facebook.com'],telegram:['telegram.org','t.me'],zalo:['zalo.me'],x:['x.com','twitter.com'],youtube:['youtube.com','youtu.be'],
};
const getUrls=(record:FinancialRecord):string[]=>[record.canonicalUrl,text(record.metadata['sourceUrl'])].filter((value):value is string=>value!==null);

const checkProvenance=(record:FinancialRecord,scope:string|null,assessment:RecordAssessment):void=>{
  const expected=domains[record.sourceId];
  for(const value of getUrls(record)){
    const url=safeUrl(value);
    if(!url){addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_URL');continue;}
    if(expected&&!expected.some(domain=>allowedHost(url.hostname,domain))){addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');continue;}
    if(record.sourceId==='facebook'&&scope!==null){
      const type=record.metadata['containerType'];
      if(!matchesFacebookPermalinkScope(value,scope,type==='group'||type==='page'?type:undefined)){
        const resolved=resolveFacebookScope(value);
        if(resolved.status==='verified'||/\/(?:posts|permalink)\//.test(url.pathname))addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
        else addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_SCOPE');
      }
      const postId=/\/(?:posts|permalink)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      const urlId=record.type==='comment'?url.searchParams.get('reply_comment_id')??url.searchParams.get('comment_id'):postId;
      if(urlId&&record.externalId&&urlId!==record.externalId) addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
    }
    if(record.sourceId==='telegram'&&scope!==null){
      if(url.hostname==='web.telegram.org'){
        const peer=/^#(-\d+)(?:_(\d+))?(?:\?[^#]*)?$/.exec(url.hash)?.[1];
        if(peer!==scope)addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
        const message=new URLSearchParams(url.hash.split('?')[1]??'').get('msg');
        if(message&&record.externalId&&message!==record.externalId)addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
      }else if(url.hostname==='t.me'){
        const parts=url.pathname.split('/').filter(Boolean);
        const alias=text(record.metadata['publicChannelUsername']);
        const legacyId=record.externalId?.split('/');
        const matchesId=parts[1]===record.externalId || (legacyId?.length===2&&legacyId[0]?.toLowerCase()===parts[0]?.toLowerCase()&&legacyId[1]===parts[1]);
        if(parts.length!==2||!matchesId)addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
        else if(!alias)addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_SCOPE');
        else if(parts[0]?.toLowerCase()!==alias.toLowerCase())addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
      }else addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_URL');
    }
  }
};
const identityKeys=(record:FinancialRecord,scope:string|null,isSocial:boolean):string[]=>{
  if(isSocial&&!scope)return [];
  const scopeKey=[record.sourceId,record.type,scope];
  const keys:string[]=[];
  const external=text(record.externalId);
  if(external)keys.push(JSON.stringify([...scopeKey,'external',external]));
  const url=record.canonicalUrl?safeUrl(record.canonicalUrl):null;
  if(url&&!url.hash)keys.push(JSON.stringify([...scopeKey,'url',url.href]));
  return keys;
};

export const assessRecord=(row:RecordEntity,registeredSources:ReadonlySet<string>):RecordAssessment=>{
  const {identityScope,...projection}=row;
  const parsed=financialRecordSchema.safeParse(projection);
  const assessment:RecordAssessment={recordId:typeof row.id==='string'?row.id:String(row.id),sourceId:typeof row.sourceId==='string'?row.sourceId:'unknown',classification:'verified',reasons:[],identityKeys:[]};
  if(!parsed.success){addAssessmentReason(assessment,'invalid','AUDIT_INVALID_SCHEMA');return assessment;}
  const record=parsed.data;
  const social=socialSourceIdSchema.safeParse(record.sourceId).success;
  const storedScope=text(identityScope);
  const metadataScope=text(record.metadata['containerId']);
  const scope=storedScope??metadataScope;
  if(identityScope!==null&&typeof identityScope!=='string')addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_SCOPE');
  if(!registeredSources.has(record.sourceId))addAssessmentReason(assessment,'needs-review','AUDIT_UNKNOWN_SOURCE');
  if(Date.parse(record.lastCollectedAt)<Date.parse(record.firstCollectedAt)||
    (record.publishedAt&&Date.parse(record.publishedAt)>Date.parse(record.lastCollectedAt)+86_400_000)||
    (record.sourceUpdatedAt&&record.publishedAt&&Date.parse(record.sourceUpdatedAt)<Date.parse(record.publishedAt)))
    addAssessmentReason(assessment,'invalid','AUDIT_INVALID_TIMESTAMP');
  if(!text(record.externalId)&&(social||!record.canonicalUrl))addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_IDENTITY');
  if(record.parentId===record.id)addAssessmentReason(assessment,'invalid','AUDIT_PARENT_MISMATCH');
  if(hasSensitiveKey(record.metadata))addAssessmentReason(assessment,'invalid','AUDIT_SENSITIVE_METADATA');
  if(social){
    if(storedScope&&metadataScope&&storedScope!==metadataScope)addAssessmentReason(assessment,'invalid','AUDIT_PROVENANCE_MISMATCH');
    if(!scope)addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_SCOPE');
    if(record.metadata['chatType']==='private'||record.metadata['conversationType']==='private'||record.metadata['permissionStatus']==='access_restricted'||record.metadata['permissionStatus']==='authorization_required')
      addAssessmentReason(assessment,'unauthorized','AUDIT_UNAUTHORIZED_SCOPE');
    if(!socialRecordTypeSchema.safeParse(record.type).success)addAssessmentReason(assessment,'invalid','AUDIT_INVALID_SOCIAL_TYPE');
    for(const reason of inspectSocialContent(record))addAssessmentReason(assessment,'invalid','AUDIT_'+reason);
    if(isSocialUiLabel(record.content)&&!assessment.reasons.includes('AUDIT_UI_NOISE_DETECTED'))addAssessmentReason(assessment,'needs-review','AUDIT_POSSIBLE_UI_NOISE');
    if(record.parentId&&scope&&record.parentId.startsWith(record.sourceId+':')){
      const parentType=record.parentId.split(':')[1];
      const prefix=record.sourceId+':'+parentType+':'+scope+':';
      if(!socialRecordTypeSchema.safeParse(parentType).success||!record.parentId.startsWith(prefix)||!text(record.parentId.slice(prefix.length)))addAssessmentReason(assessment,'invalid','AUDIT_PARENT_MISMATCH');
    }
    if(record.type==='comment'&&!record.parentId)addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_PARENT');
    if(!isVerifiedDeliveryRecord(record))addAssessmentReason(assessment,'needs-review','AUDIT_LEGACY_UNVERIFIED');
    if(record.sourceId==='zalo')addAssessmentReason(assessment,'needs-review','AUDIT_ZALO_IDENTITY_UNVERIFIED');
  }else if(record.sourceId!=='mock'&&!record.canonicalUrl&&!metadataScope)addAssessmentReason(assessment,'needs-review','AUDIT_UNVERIFIED_SCOPE');
  checkProvenance(record,scope,assessment);
  return {...assessment,identityKeys:identityKeys(record,scope,social)};
};
