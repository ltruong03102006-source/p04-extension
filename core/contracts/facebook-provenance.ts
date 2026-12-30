import type { FinancialRecord } from './record';

export interface FacebookPermalinkIdentity {
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
  readonly postId: string;
  readonly commentId: string | null;
  readonly replyId: string | null;
  readonly postUrl: string;
  readonly itemUrl: string;
}

export const parseFacebookPermalinkIdentity = (raw: unknown): FacebookPermalinkIdentity | null => {
  if(typeof raw!=='string') return null;
  try {
    const url=new URL(raw);
    if(url.protocol!=='https:'||!['www.facebook.com','facebook.com','m.facebook.com'].includes(url.hostname)||url.port||url.username||url.password||url.hash) return null;
    const group=/^\/groups\/([A-Za-z0-9._-]+)\/(?:posts|permalink)\/(\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname);
    const page=/^\/pages\/[^/]+\/(\d+)\/(?:posts|permalink)\/(\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname)
      ?? /^\/([A-Za-z0-9._-]+)\/(?:posts|permalink)\/(\d+|pfbid[A-Za-z0-9]+)\/?$/i.exec(url.pathname);
    const match=group??page;
    if(!match?.[1]||!match[2])return null;
    const comments=url.searchParams.getAll('comment_id'), replies=url.searchParams.getAll('reply_comment_id');
    const commentId=comments[0]??null, replyId=replies[0]??null;
    if(comments.length>1||replies.length>1||(commentId!==null&&!/^[1-9]\d*$/.test(commentId))||
       (replyId!==null&&(!/^[1-9]\d*$/.test(replyId)||commentId===null||replyId===commentId)))return null;
    const postUrl=url.origin+url.pathname;
    const itemUrl=new URL(postUrl);
    if(commentId)itemUrl.searchParams.set('comment_id',commentId);
    if(replyId)itemUrl.searchParams.set('reply_comment_id',replyId);
    return {containerId:match[1],containerType:group?'group':'page',postId:match[2],commentId,replyId,postUrl,itemUrl:itemUrl.href};
  }catch{return null;}
};

export const getFacebookRecordLink = (record: Pick<FinancialRecord,'externalId'|'metadata'>): FacebookPermalinkIdentity | null => {
  const identity=parseFacebookPermalinkIdentity(record.metadata['sourceUrl']);
  if(!identity||identity.containerId!==record.metadata['containerId']||identity.postId!==record.metadata['rootId']||
    (identity.replyId??identity.commentId??identity.postId)!==record.externalId)return null;
  if(identity.commentId&&(record.metadata['parentPostId']!==identity.postId||
    record.metadata['rootCommentId']!==identity.commentId||record.metadata['replyCommentId']!==identity.replyId))return null;
  return identity;
};