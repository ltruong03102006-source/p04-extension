import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  FACEBOOK_VIRTUALIZED_ATTR,
  dedupeElementsByIdentity,
  isCommentPermalink,
  matchesFacebookPermalinkScope,
  parseFacebookDomCandidate,
  parseFacebookDomComment,
  parseFacebookTimestamp,
  type FacebookScopeResolution,
} from '@/collectors/adapters/facebook';
import type { SocialRecord } from '@/core/contracts';
import { parseFacebookPermalinkIdentity } from '@/core/contracts/facebook-provenance';

type VerifiedFacebookScope = Extract<FacebookScopeResolution, { status: 'verified' }>;

const ARTICLE = '[role="article"]';
const CONTENT = FACEBOOK_VERIFIED_CONTENT_SELECTORS.join(',');
const UI_CONTROL = '[role="button"], [role="navigation"], [role="status"], button, nav';

const timestampEvidence = (links:readonly Element[],collectedAt:string):string|null => {
  const candidates=new Set<string>();
  const now=Date.parse(collectedAt);
  for(const link of links){
    for(const node of [link,...Array.from(link.querySelectorAll('time[datetime],abbr[data-utime],[title],[aria-label]'))]){
      const epoch=node.getAttribute('data-utime');
      const unix=epoch&&/^\d{10}$/.test(epoch)?Number(epoch)*1000:null;
      if(unix!==null&&unix<=now)candidates.add(new Date(unix).toISOString());
      for(const attr of ['datetime','title','aria-label']){
        const value=parseFacebookTimestamp(node.getAttribute(attr),now);
        if(value&&Date.parse(value)<=now)candidates.add(value);
      }
    }
    const value=parseFacebookTimestamp(link.textContent,now);
    if(value&&Date.parse(value)<=now)candidates.add(value);
  }
  if(candidates.size!==1)return null;
  return candidates.values().next().value??null;
};

const ownedElements = <T extends Element>(root: Element, selector: string): T[] => {
  const owner = root.closest(ARTICLE);
  return Array.from(root.querySelectorAll<T>(selector)).filter((node) => node.closest(ARTICLE) === owner);
};

const cleanText = (node: Element): string => {
  const wrapper = node.ownerDocument.createElement('div');
  wrapper.appendChild(node.cloneNode(true));
  for (const control of wrapper.querySelectorAll(UI_CONTROL + ', ' + ARTICLE)) {
    control.remove();
  }
  return wrapper.textContent?.trim() ?? '';
};

const postBoundary = (message: Element): Element | null =>
  message.closest(ARTICLE) ?? message.closest(`[${FACEBOOK_VIRTUALIZED_ATTR}]`) ?? message.closest('[role="dialog"]');

const readPost = (
  message: Element,
  scope: VerifiedFacebookScope,
  containerName: string | null,
  collectedAt: string,
  pageUrl?:string,
): SocialRecord | null => {
  const boundary = postBoundary(message);
  if (!boundary || message.closest(UI_CONTROL)) return null;
  const links = ownedElements<HTMLAnchorElement>(boundary, 'a[href]').filter((anchor) =>
    !message.contains(anchor) &&
    !anchor.closest(UI_CONTROL) &&
    !isCommentPermalink(anchor.href) &&
    matchesFacebookPermalinkScope(anchor.href, scope.containerId, scope.containerType),
  );
  const messages = dedupeElementsByIdentity(ownedElements(boundary, CONTENT));
  const pageIdentity=parseFacebookPermalinkIdentity(pageUrl);
  const modal=message.closest('[role="dialog"]');
  const hasSingleDetail=modal
    ? message.ownerDocument.querySelectorAll('[role="dialog"]').length===1&&modal.querySelectorAll(CONTENT).length===1
    : message.ownerDocument.querySelectorAll(CONTENT).length===1;
  const permalinkFallback=links.length===0&&pageIdentity&&pageIdentity.containerId===scope.containerId&&
    pageIdentity.containerType===scope.containerType&&hasSingleDetail ? pageIdentity.postUrl:null;
  if(links.length===0&&!permalinkFallback)return null;
  const media = ownedElements(boundary, 'img, video').some((node) =>
    message.contains(node) || (node.tagName.toLowerCase() === 'video' && !node.closest(UI_CONTROL)),
  );
  const contentText = cleanText(message);
  const result = parseFacebookDomCandidate({
    containerId: scope.containerId,
    containerType: scope.containerType,
    containerName,
    contentText,
    candidateLinks: permalinkFallback?[permalinkFallback]:links.map((link) => link.href),
    timestampText: timestampEvidence(links,collectedAt),
    messageElementCount: messages.length,
    isPlaceholder: contentText.length === 0 && !media,
    isVirtualizedBoundary: boundary.closest(`[${FACEBOOK_VIRTUALIZED_ATTR}]`) !== null,
    hasMedia: media,
    collectedAt,
  });
  return result.status === 'parsed'
    ? { ...result.record, metadata: { ...result.record.metadata, elementRole: message.getAttribute('role') } }
    : null;
};

const readComment = (
  article: Element,
  scope: VerifiedFacebookScope,
  containerName: string | null,
  collectedAt: string,
): SocialRecord | null => {
  if (ownedElements(article, CONTENT).length > 0) return null;
  const links = ownedElements<HTMLAnchorElement>(article, 'a[href]').filter((anchor) =>
    isCommentPermalink(anchor.href) && !anchor.closest(UI_CONTROL) &&
    matchesFacebookPermalinkScope(anchor.href, scope.containerId, scope.containerType),
  );
  if (links.length === 0) return null;
  const blocks = ownedElements<HTMLElement>(article, 'div[dir="auto"]').filter((node) =>
    !node.closest(UI_CONTROL) && !node.closest('a[href], h1, h2, h3, h4, header'),
  );
  const contentText = blocks.filter((node) =>
    !blocks.some((child) => child !== node && node.contains(child)),
  ).map(cleanText).filter(Boolean).join('\n');
  const candidates = new Map<string, SocialRecord>();
  for (const link of links) {
    const record = parseFacebookDomComment({
      containerId: scope.containerId,
      containerType: scope.containerType,
      containerName,
      commentPermalink: link.href,
      contentText,
      ariaLabel: article.getAttribute('aria-label'),
      timestampText: timestampEvidence([link],collectedAt),
      collectedAt,
    });
    if (record) candidates.set(record.id, record);
  }
  return candidates.size === 1 ? candidates.values().next().value ?? null : null;
};

export const readFacebookDomEvents = (
  document: Document,
  scope: VerifiedFacebookScope,
  collectedAt: string,
  sentIds: ReadonlySet<string>,
  maxBatchSize: number,
  alreadyObserved?:(record:SocialRecord)=>boolean,
  authorizedDisplayName?:string,
  pageUrl?:string,
): readonly SocialRecord[] => {
  const events: SocialRecord[] = [];
  const seen = new Set<string>();
  const containerName = authorizedDisplayName ?? (document.title.trim() || null);
  const add = (record: SocialRecord | null): void => {
    if (record && !sentIds.has(record.id) && !alreadyObserved?.(record) && !seen.has(record.id) && events.length < maxBatchSize) {
      events.push(record);
      seen.add(record.id);
    }
  };
  for (const message of document.querySelectorAll(CONTENT)) {
    if (events.length >= maxBatchSize) break;
    add(readPost(message, scope, containerName, collectedAt,pageUrl));
  }
  for (const article of document.querySelectorAll(ARTICLE)) {
    if (events.length >= maxBatchSize) break;
    add(readComment(article, scope, containerName, collectedAt));
  }
  return events;
};
