import type { FinancialRecord } from './record';

export const hasZaloDomEvidence = (record:Pick<FinancialRecord,'externalId'|'metadata'>):boolean=>{
  const scope=record.metadata['containerId'];
  return typeof scope==='string'&&/^g\d+$/.test(scope)&&typeof record.externalId==='string'&&record.externalId.trim().length>0&&
    record.metadata['domConversationId']===scope&&record.metadata['domElementId']===record.externalId&&
    record.metadata['selectorProfile']==='zalo-web-v2';
};