import { buildSocialStableKey, socialRecordSchema, type SocialRecord, type SocialSourceId } from '@/core/contracts';

export const SOCIAL_QUALITY_POLICY_VERSION = 2;

export type SocialQualityReason =
  | 'INVALID_RECORD_SCHEMA'
  | 'INVALID_SOURCE_PROVENANCE'
  | 'MISSING_IDENTITY'
  | 'UNVERIFIED_IDENTITY'
  | 'IDENTITY_CONFLICT'
  | 'EMPTY_CONTENT'
  | 'UI_NOISE_DETECTED'
  | 'UNVERIFIED_PARENT'
  | 'PARENT_MISMATCH'
  | 'INVALID_TIMESTAMP'
  | 'SENSITIVE_METADATA';

export interface SocialQualityContext {
  readonly source: SocialSourceId;
  readonly scopeId: string;
  readonly runId: string | null;
  readonly evaluatedAt: string;
}

export interface SocialQualityResult {
  readonly decision: 'accepted' | 'rejected' | 'quarantined';
  readonly sourceId: SocialSourceId;
  readonly scopeId: string;
  readonly runId: string | null;
  readonly recordReference: string | null;
  readonly reasons: readonly SocialQualityReason[];
  readonly policyVersion: number;
  readonly evaluatedAt: string;
  readonly record: SocialRecord | null;
}

const UI_LABELS = new Set([
  'thích', 'bình luận', 'chia sẻ', 'phản hồi', 'xem thêm',
  'xem tất cả bình luận', 'đang tải', 'gửi tin nhắn',
  'like', 'comment', 'share', 'see more', 'reply',
]);

export const visibleText = (value: string | null): string =>
  (value ?? '').replace(/[\u200B-\u200F\uFEFF\u2060]/g, '').trim();

const isValidMediaUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
};

const hasMediaEvidence = (record: Pick<SocialRecord,'metadata'>): boolean => {
  const imageUrls = record.metadata['imageUrls'];
  if (Array.isArray(imageUrls) && imageUrls.length > 0) {
    return imageUrls.some(isValidMediaUrl);
  }
  return record.metadata['hasMedia'] === true;
};

export const hasSensitiveKey = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.some(hasSensitiveKey);
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.entries(value).some(([key, nested]) =>
    /^(cookie|cookies|authorization|access_?token|session_?token|password|secret|api_?key)$/i.test(key) ||
    hasSensitiveKey(nested),
  );
};

export const isSocialUiLabel = (content:string|null):boolean => UI_LABELS.has(visibleText(content).toLocaleLowerCase());

export const inspectSocialContent = (record:Pick<SocialRecord,'content'|'metadata'>):SocialQualityReason[] => {
  const reasons:SocialQualityReason[]=[];
  if(hasSensitiveKey(record.metadata)) reasons.push('SENSITIVE_METADATA');
  if(visibleText(record.content).length===0&&!hasMediaEvidence(record)) reasons.push('EMPTY_CONTENT');
  const role=record.metadata['elementRole'];
  if((role==='navigation'||role==='button'||role==='status')&&isSocialUiLabel(record.content)) reasons.push('UI_NOISE_DETECTED');
  return reasons;
};

export const isLinkedDiscussionParent = (record: SocialRecord): boolean => {
  const relatedContainerId = record.metadata['relatedContainerId'];
  const relatedPostId = record.metadata['relatedPostId'];
  const threadId = record.metadata['threadId'];
  const discussionPeerId = record.metadata['discussionPeerId'];
  return record.source === 'telegram' && record.collectionMethod === 'dom' && record.type === 'comment' &&
    typeof discussionPeerId === 'string' && /^-\d+$/.test(discussionPeerId) &&
    typeof threadId === 'string' && /^[1-9]\d*$/.test(threadId) && record.containerId === discussionPeerId + '_' + threadId &&
    typeof relatedContainerId === 'string' && /^-\d+$/.test(relatedContainerId) &&
    typeof relatedPostId === 'string' && /^[1-9]\d*$/.test(relatedPostId) &&
    record.rootId === relatedPostId &&
    record.parentId === buildSocialStableKey({source:'telegram',type:'post',containerId:relatedContainerId,externalId:relatedPostId,sourceUrl:null});
};

export class SocialDataQualityGate {
  evaluate(candidate: unknown, context: SocialQualityContext): SocialQualityResult {
    const parsed = socialRecordSchema.safeParse(candidate);
    const record = parsed.success ? parsed.data : null;
    const reasons: SocialQualityReason[] = [];
    let decision: SocialQualityResult['decision'] = 'accepted';

    if (!record) {
      reasons.push('INVALID_RECORD_SCHEMA');
      decision = 'rejected';
    } else {
      if (record.source !== context.source || record.containerId !== context.scopeId) {
        reasons.push('INVALID_SOURCE_PROVENANCE');
        decision = 'rejected';
      }
      if (visibleText(record.externalId).length === 0) {
        reasons.push('MISSING_IDENTITY');
        if (decision !== 'rejected') decision = 'quarantined';
      } else if (record.identityConfidence !== 'high') {
        reasons.push('UNVERIFIED_IDENTITY');
        if (decision !== 'rejected') decision = 'quarantined';
      } else if (record.id !== buildSocialStableKey(record)) {
        reasons.push('IDENTITY_CONFLICT');
        if (decision !== 'rejected') decision = 'quarantined';
      }
      const contentProblems=inspectSocialContent(record);
      if(contentProblems.length>0){reasons.push(...contentProblems);decision='rejected';}
      if (record.parentId !== null) {
        const parentType = record.parentId.split(':')[1] ?? '';
        const prefix = `${record.source}:${parentType}:${record.containerId}:`;
        if (
          record.parentId === record.id ||
          (!record.parentId.startsWith(prefix) && !isLinkedDiscussionParent(record))
        ) {
          reasons.push('PARENT_MISMATCH');
          decision = 'rejected';
        } else if (
          (parentType !== 'post' && parentType !== 'comment' && parentType !== 'message') ||
          (!isLinkedDiscussionParent(record) && (visibleText(record.parentId.slice(prefix.length)).length === 0 ||
          record.parentId.slice(prefix.length) === 'unresolved'))
        ) {
          reasons.push('UNVERIFIED_PARENT');
          if (decision !== 'rejected') decision = 'quarantined';
        }
      } else if (record.type === 'comment') {
        reasons.push('UNVERIFIED_PARENT');
        if (decision !== 'rejected') decision = 'quarantined';
      }
      if (record.publishedAt !== null &&
        Date.parse(record.publishedAt) > Date.parse(context.evaluatedAt) + 86_400_000) {
        reasons.push('INVALID_TIMESTAMP');
        if (decision !== 'rejected') decision = 'quarantined';
      }
    }

    return {
      decision,
      sourceId: context.source,
      scopeId: context.scopeId,
      runId: context.runId,
      recordReference: record?.externalId ?? null,
      reasons,
      policyVersion: SOCIAL_QUALITY_POLICY_VERSION,
      evaluatedAt: context.evaluatedAt,
      record,
    };
  }
}
