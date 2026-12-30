import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { getTelegramRecordLinks, hasTelegramDomEvidence, matchesTelegramWebMessage } from '@/core/contracts/telegram-provenance';
import { isVerifiedDeliveryRecord } from '@/core/contracts';
import { selectTelegramWebMessageBody,readTelegramWebReactions,parseTelegramWebTitleDate,readTelegramWebTimestamp } from '@/collectors/adapters/telegram';
import { telegramRecordAllowed } from '@/infrastructure/browser/telegram-runtime';
import { DEFAULT_TELEGRAM_CONFIG } from '@/infrastructure/browser/telegram-handlers';
import { normalizeTelegramWebItem } from '@/collectors/adapters/telegram';

const peer='-1001234567890';
const url='https://web.telegram.org/a/#'+peer+'?msg=42';
const metadata={
  containerId: peer, sourceUrl: url, collectionMethod:'dom',
  domBodyVersion:2,domListKey:peer+'_-1_thread',domElementId:'message-42',
  socialVerificationVersion:1,identityConfidence:'high',
  socialQualityDecision:'accepted',socialQualityPolicyVersion:2,
};
const record={sourceId:'telegram',externalId:'42',metadata};

describe('Telegram source traceability',()=>{
  it('requires exact message ID, peer, and route, not just a matching URL prefix',()=>{
    expect(matchesTelegramWebMessage(peer,'42',url)).toBe(true);
    expect(matchesTelegramWebMessage(peer,'42',url.replace('42','43'))).toBe(false);
    expect(matchesTelegramWebMessage(peer,'42',url.replace(peer,peer+'_100'))).toBe(false);
    expect(matchesTelegramWebMessage(peer,'42',url+'&msg=43')).toBe(false);
    expect(matchesTelegramWebMessage(peer,'42','https://other.example/#'+peer+'?msg=42')).toBe(false);
    expect(hasTelegramDomEvidence(record)).toBe(true);
    expect(hasTelegramDomEvidence({...record,metadata:{...metadata,domBodyVersion:2,domListKey:'-1009876543210_-1_thread'}})).toBe(false);
    expect(hasTelegramDomEvidence({...record,metadata:{...metadata,domElementId:'message-43'}})).toBe(false);
  });
  it('links verified channel posts and distinguishes an unverified old row',()=>{
    expect(getTelegramRecordLinks(record).message).toBe('https://t.me/c/1234567890/42');
    expect(isVerifiedDeliveryRecord(record)).toBe(true);
    const legacy={...record,metadata:{...metadata,domBodyVersion:2,domListKey:null}};
    expect(isVerifiedDeliveryRecord(legacy)).toBe(false);
    expect(getTelegramRecordLinks(legacy)).toEqual({message:null,parent:null,conversation:'https://web.telegram.org/a/#'+peer});
  });
  it('builds a comment link from the verified discussion, not the unrelated channel message ID',()=>{
    const discussion='-1009876543210_100';
    const comment={...record,metadata:{...metadata,
      containerId:discussion,sourceUrl:'https://web.telegram.org/a/#'+discussion+'?msg=42',
      domBodyVersion:2,domListKey:discussion+'_thread',discussionPeerId:'-1009876543210',threadId:'100',
      relatedContainerId:peer,relatedPostId:'200'}};
    expect(getTelegramRecordLinks(comment)).toEqual({
      message:'https://t.me/c/1234567890/200?comment=42',
      parent:'https://t.me/c/1234567890/200',
      conversation:'https://web.telegram.org/a/#'+discussion,
    });
  });
  it('does not fabricate a public message link for a basic group',()=>{
    const group='-5365104908';
    expect(getTelegramRecordLinks({...record,metadata:{...metadata,
      containerId:group,sourceUrl:'https://web.telegram.org/a/#'+group+'?msg=42',
      domBodyVersion:2,domListKey:group+'_-1_thread'}})).toEqual({message:null,parent:null,conversation:'https://web.telegram.org/a/#'+group});
  });
  it('rejects messages without DOM evidence at runtime even if the group is authorized',()=>{
    const config={...DEFAULT_TELEGRAM_CONFIG,targets:[{
      source:'telegram' as const,containerId:peer,containerType:'channel' as const,displayName:'Fixture',
      enabled:true,scopeVerified:true,permissionStatus:'authorized' as const,
      preferredMethod:'dom' as const,collectionStatus:'ready' as const,
    }]};
    const base=normalizeTelegramWebItem({
      externalId:'42',webChatId:peer,containerName:'Fixture',chatType:'channel',text:'Post',
      publishedAt:null,updatedAt:null,replyToMessageId:null,hasMedia:false,isEdited:false,sourceUrl:url,
    },{collectedAt:'2026-12-30T12:00:00Z',selectorProfile:'web-a-verified'});
    if (!base) throw new Error('Missing fixture');
    expect(telegramRecordAllowed(config,base)).toBe(false);
    expect(telegramRecordAllowed(config,{...base,metadata:{...base.metadata,domBodyVersion:2,domListKey:peer+'_-1_thread',domElementId:'message-42'}})).toBe(true);
  });
  it('reads only precise date titles and rejects ambiguous or invalid calendar dates',()=>{
    expect(parseTelegramWebTitleDate('Nov 12, 2026, 20:35:44')).toBe(new Date(2026,10,12,20,35,44).toISOString());
    expect(parseTelegramWebTitleDate('Feb 31, 2026, 20:35:44')).toBeNull();
    expect(parseTelegramWebTitleDate('20:35')).toBeNull();
  });
  it('uses the owned Today date group and visible time instead of collection time',()=>{
    const doc=parseHTML('<div class="message-date-group"><div class="sticky-date"><span class="sticky-date-text">Today</span></div><div class="message-list-item"><span class="MessageMeta"><span class="message-time">20:33</span></span></div></div>').document;
    const item=doc.querySelector('.message-list-item');
    if(!item)throw new Error('Missing fixture');
    const now=new Date(2026,11,30,22,0).toISOString();
    expect(readTelegramWebTimestamp(item,now)).toEqual({publishedAt:new Date(2026,11,30,20,33).toISOString(),precision:'minute'});
    const label=doc.querySelector('.sticky-date-text');
    if(!label)throw new Error('Missing date');
    label.textContent='Yesterday';
    expect(readTelegramWebTimestamp(item,now)).toEqual({publishedAt:new Date(2026,11,29,20,33).toISOString(),precision:'minute'});
    label.textContent='November 12';
    expect(readTelegramWebTimestamp(item,now)).toEqual({publishedAt:null,precision:null});
  });
  it('extracts observed reaction labels and exact counts but does not guess compact counts',()=>{
    const doc=parseHTML('<div class="message-list-item"><div class="Reactions"><button class="message-reaction"><div class="ReactionStaticEmoji"><img alt=""><img alt="Red Heart"></div><span>65</span></button><button class="message-reaction"><div class="ReactionStaticEmoji"><img alt="Thumbs up"></div><span>1K</span></button></div></div>').document;
    const item=doc.querySelector('.message-list-item');
    if(!item)throw new Error('Missing fixture');
    expect(readTelegramWebReactions(item)).toEqual([{label:'Red Heart',count:65}]);
  });
  it('does not mistake a quoted or preview message for the original message body',()=>{
    const item=(body:string)=>{
      const doc=parseHTML('<div class="message-list-item"><div class="message-content-wrapper"><div class="message-content">'+body+'</div></div></div>').document;
      const node=doc.querySelector('.message-list-item');
      if(!node) throw new Error('Missing fixture');
      return node;
    };
    const quote='<div class="Reply"><div class="text-content"><span class="message-text-content">Wrong quoted text</span></div></div>';
    const preview='<div class="WebPage"><div class="text-content"><span class="message-text-content">Wrong preview</span></div><img class="full-media"></div>';
    expect(selectTelegramWebMessageBody(item(quote+preview))).toBeNull();
    expect(selectTelegramWebMessageBody(item(quote+preview+'<div class="text-content"><span class="message-text-content">Actual message</span></div>'))?.text?.textContent).toBe('Actual message');
    expect(selectTelegramWebMessageBody(item('<img class="full-media">'))).toMatchObject({text:null,hasMedia:true});
    expect(selectTelegramWebMessageBody(item('<div class="content-inner">UI only</div>'))).toBeNull();
  });
});