import {
  buildSocialStableKey,
  type AuthorizedSocialTarget,
  type SocialRecord,
} from '@/core/contracts';
import {
  selectSocialCollectionMethod,
  type AuthorizedSocialTargetRegistry,
  type SocialDomCollector,
  type SocialSourceCapabilities,
} from '@/collectors/social';

export const TELEGRAM_WEB_ORIGIN = 'https://web.telegram.org';
export const TELEGRAM_WEB_MAX_BATCH_SIZE = 25;

export const selectLatestTelegramWebItems = <T>(
  items: readonly T[],
  limit = TELEGRAM_WEB_MAX_BATCH_SIZE,
): readonly T[] => {
  const boundedLimit = Math.max(1, Math.min(TELEGRAM_WEB_MAX_BATCH_SIZE, limit));
  return items.slice(Math.max(0, items.length - boundedLimit));
};

const TELEGRAM_LIST_BOUNDARY = '.MessageList[data-list-key]';

const selectExactTelegramList = (document: Document, peerId: string, threadId: string | null): readonly Element[] => {
  if (!/^-\d+$/.test(peerId) || (threadId !== null && !/^[1-9]\d*$/.test(threadId))) return [];
  const key = peerId + '_' + (threadId ?? '-1') + '_thread';
  const lists = Array.from(document.querySelectorAll(TELEGRAM_LIST_BOUNDARY)).filter(list=>list.getAttribute('data-list-key')===key);
  if(lists.length!==1)return [];
  const list=lists[0];
  if(!list)return [];
  return Array.from(list.querySelectorAll('div.message-list-item[data-message-id]')).filter(item=>{
    const messageId=item.getAttribute('data-message-id')??'';
    return item.closest(TELEGRAM_LIST_BOUNDARY)===list && /^[1-9]\d*$/.test(messageId) &&
      item.id==='message-'+messageId && !item.classList.contains('ActionMessage') && messageId!==threadId;
  });
};

export const selectTelegramWebConversationItems=(document:Document,peerId:string):readonly Element[]=>
  selectExactTelegramList(document,peerId,null);

export const selectVerifiedTelegramThreadItems=(document:Document,peerId:string,threadId:string):readonly Element[]=>
  selectExactTelegramList(document,peerId,threadId);
const NON_BODY = '.Reply,.reply,.message-reply,.message-title,.MessageMeta,.Reactions,.CommentButton,.message-action-buttons-container,.web-page,.WebPage,button,[role="button"]';

export const selectTelegramWebMessageBody = (item: Element): { readonly text: Element | null; readonly hasMedia: boolean } | null => {
  const wrappers = Array.from(item.querySelectorAll('.message-content-wrapper')).filter(node=>node.closest('div.message-list-item')===item);
  if (wrappers.length!==1) return null;
  const wrapper=wrappers[0];
  if (!wrapper) return null;
  const bodies=Array.from(wrapper.querySelectorAll('.message-content')).filter(node=>node.closest('.message-content-wrapper')===wrapper&&!node.closest(NON_BODY));
  if (bodies.length!==1) return null;
  const body=bodies[0];
  if (!body) return null;
  const owned=(node:Element):boolean=>node.closest('.message-content')===body && node.closest('div.message-list-item')===item && !node.closest(NON_BODY);
  const texts=Array.from(body.querySelectorAll('.text-content > span.message-text-content')).filter(owned);
  if (texts.length>1) return null;
  const hasMedia=Array.from(body.querySelectorAll('img.full-media, img.media-inner, video, .Album, .Photo')).some(owned);
  if (texts.length===0&&!hasMedia) return null;
  return { text: texts[0]??null, hasMedia };
};

const countText = (value: string | null): number | null => {
  const raw = value?.trim() ?? '';
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null;
  const count = Number(raw.replace(/,/g,''));
  return Number.isSafeInteger(count) ? count : null;
};

export const readTelegramWebReactions = (item: Element): { label: string; count: number }[] => {
  const result: { label: string; count: number }[]=[];
  for (const button of Array.from(item.querySelectorAll('.Reactions button.message-reaction'))) {
    if (button.closest('div.message-list-item')!==item || button.closest('.Reply,.reply,.message-reply,.WebPage,.web-page')) continue;
    const labels = [...new Set(Array.from(button.querySelectorAll('.ReactionStaticEmoji img[alt]'))
      .map(image=>image.getAttribute('alt')?.trim()??'').filter(Boolean))];
    const counts = Array.from(button.children).filter(child=>child.tagName==='SPAN').map(child=>countText(child.textContent)).filter((count):count is number=>count!==null);
    if (labels.length===1 && labels[0] && counts.length===1 && counts[0]!==undefined) result.push({label:labels[0],count:counts[0]});
  }
  return result;
};

export const parseTelegramWebTitleDate = (title: string | null): string | null => {
  const match=/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2})$/.exec(title?.trim()??'');
  if (!match) return null;
  const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(match[1]??'');
  const day=Number(match[2]),year=Number(match[3]),hours=Number(match[4]),minutes=Number(match[5]),seconds=Number(match[6]);
  const date=new Date(year,month,day,hours,minutes,seconds);
  return date.getFullYear()===year && date.getMonth()===month && date.getDate()===day &&
    date.getHours()===hours && date.getMinutes()===minutes && date.getSeconds()===seconds ? date.toISOString():null;
};

export const readTelegramWebTimestamp = (item: Element, collectedAt: string): { publishedAt: string | null; precision: 'second' | 'minute' | null } => {
  const missing={publishedAt:null,precision:null} as const;
  const time=Array.from(item.querySelectorAll('.MessageMeta .message-time')).find(node=>node.closest('div.message-list-item')===item&&!node.closest('.Reply,.reply,.message-reply,.WebPage,.web-page'));
  if (!time) return missing;
  const exact=parseTelegramWebTitleDate(time.getAttribute('title')??time.closest('.MessageMeta')?.getAttribute('title')??null);
  if (exact) return {publishedAt:exact,precision:'second'};
  const label=item.closest('.message-date-group')?.querySelector(':scope > .sticky-date > .sticky-date-text')?.textContent?.trim();
  const clock=/^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.textContent?.trim()??'');
  if (!clock || !label) return missing;
  const collected=new Date(collectedAt);
  if (!Number.isFinite(collected.getTime())) return missing;
  let date:Date;
  if (label==='Today'||label==='Yesterday') {
    date=new Date(collected.getFullYear(),collected.getMonth(),collected.getDate()-(label==='Yesterday'?1:0),Number(clock[1]),Number(clock[2]),0);
  } else {
    const full=/^(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})$/.exec(label);
    if (!full) return missing;
    const fullDate=parseTelegramWebTitleDate((full[1]??'').slice(0,3)+' '+full[2]+', '+full[3]+', '+clock[1]+':'+clock[2]+':00');
    if (!fullDate) return missing;
    date=new Date(fullDate);
  }
  if (date.getTime()>collected.getTime()+60_000) return missing;
  return {publishedAt:date.toISOString(),precision:'minute'};
};

export interface TelegramWebDomEventMessage {
  readonly type: 'social.dom_events';
  readonly payload: {
    readonly source: 'telegram';
    readonly containerId: string;
    readonly pageUrl: string;
    readonly capturedAt: string;
    readonly events: readonly SocialRecord[];
  };
}

export const isTelegramWebUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' && parsed.hostname === 'web.telegram.org'
    );
  } catch {
    return false;
  }
};

export interface BatchEnqueueResult {
  readonly accepted: boolean;
  readonly reason:
    | 'enqueued'
    | 'duplicate'
    | 'conversation_mismatch'
    | 'queue_full'
    | 'low_confidence';
}

export class TelegramWebBatchBuffer {
  private readonly maxSize: number;
  private activeContainerId: string | null = null;
  private readonly queue: SocialRecord[] = [];
  private readonly seenKeys = new Set<string>();

  constructor(maxSize: number = TELEGRAM_WEB_MAX_BATCH_SIZE) {
    this.maxSize = Math.max(
      1,
      Math.min(TELEGRAM_WEB_MAX_BATCH_SIZE, maxSize),
    );
  }

  setActiveContainer(containerId: string | null): void {
    const normalized = containerId?.trim() || null;
    if (normalized !== this.activeContainerId) {
      this.queue.length = 0;
      this.seenKeys.clear();
      this.activeContainerId = normalized;
    }
  }

  getActiveContainer(): string | null {
    return this.activeContainerId;
  }

  size(): number {
    return this.queue.length;
  }

  enqueue(record: SocialRecord): BatchEnqueueResult {
    if (record.identityConfidence !== 'high' || !record.externalId) {
      return { accepted: false, reason: 'low_confidence' };
    }
    if (
      !this.activeContainerId ||
      record.containerId !== this.activeContainerId
    ) {
      return { accepted: false, reason: 'conversation_mismatch' };
    }
    const key = buildSocialStableKey(record);
    if (this.seenKeys.has(key)) {
      return { accepted: false, reason: 'duplicate' };
    }
    if (this.queue.length >= this.maxSize) {
      return { accepted: false, reason: 'queue_full' };
    }
    this.seenKeys.add(key);
    this.queue.push(record);
    return { accepted: true, reason: 'enqueued' };
  }

  flush(
    pageUrl: string,
    capturedAt: string,
  ): TelegramWebDomEventMessage | null {
    if (!this.activeContainerId || this.queue.length === 0) {
      return null;
    }
    const events = this.queue.splice(0, this.maxSize);
    this.seenKeys.clear();
    return {
      type: 'social.dom_events',
      payload: {
        source: 'telegram',
        containerId: this.activeContainerId,
        pageUrl,
        capturedAt,
        events,
      },
    };
  }

  teardown(): void {
    this.queue.length = 0;
    this.seenKeys.clear();
    this.activeContainerId = null;
  }
}

export interface TelegramWebDomCollectorOptions {
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly readVisibleRecords: (
    target: AuthorizedSocialTarget,
  ) => Promise<readonly SocialRecord[]>;
}

export class TelegramWebDomCollector implements SocialDomCollector {
  readonly capabilities: SocialSourceCapabilities = {
    source: 'telegram',
    methods: ['dom'],
    modes: ['event-driven'],
    recordTypes: ['post', 'message', 'comment'],
    requiresUserAuth: true,
    requiresBrowserTabForDom: true,
  };

  constructor(private readonly options: TelegramWebDomCollectorOptions) {}

  isSupportedUrl(url: string): boolean {
    return isTelegramWebUrl(url);
  }

  async collectVisible(
    target: AuthorizedSocialTarget,
  ): Promise<readonly SocialRecord[]> {
    const selection = selectSocialCollectionMethod(this.capabilities, target);
    if (selection.method !== 'dom') {
      return [];
    }
    if (
      !this.options.targetRegistry.isAuthorizedForMethod(
        'telegram',
        target.containerId,
        'dom',
      )
    ) {
      return [];
    }
    const items = await this.options.readVisibleRecords(target);
    return items.filter(
      (item) =>
        item.source === 'telegram' &&
        item.collectionMethod === 'dom' &&
        item.containerId === target.containerId &&
        item.identityConfidence === 'high' &&
        item.externalId !== null,
    );
  }
}
