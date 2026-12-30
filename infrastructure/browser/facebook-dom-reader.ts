import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  FACEBOOK_VIRTUALIZED_ATTR,
  dedupeElementsByIdentity,
  isCommentPermalink,
  matchesFacebookPermalinkScope,
  parseFacebookDomCandidate,
  parseFacebookDomComment,
  type FacebookScopeResolution,
} from '@/collectors/adapters/facebook';
import type { SocialRecord } from '@/core/contracts';

type VerifiedFacebookScope = Extract<FacebookScopeResolution, { status: 'verified' }>;

const ARTICLE = '[role="article"]';
const CONTENT = FACEBOOK_VERIFIED_CONTENT_SELECTORS.join(',');
const UI_CONTROL = '[role="button"], [role="navigation"], [role="status"], button, nav';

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
): SocialRecord | null => {
  const boundary = postBoundary(message);
  if (!boundary || message.closest(UI_CONTROL)) return null;
  const links = ownedElements<HTMLAnchorElement>(boundary, 'a[href]').filter((anchor) =>
    !message.contains(anchor) &&
    !anchor.closest(UI_CONTROL) &&
    !isCommentPermalink(anchor.href) &&
    matchesFacebookPermalinkScope(anchor.href, scope.containerId, scope.containerType),
  );
  if (links.length === 0) return null;
  const messages = dedupeElementsByIdentity(ownedElements(boundary, CONTENT));
  const timestamp = links.find((anchor) => anchor.getAttribute('aria-label') || anchor.textContent?.trim());
  const media = ownedElements(boundary, 'img, video').some((node) =>
    message.contains(node) || (node.tagName.toLowerCase() === 'video' && !node.closest(UI_CONTROL)),
  );
  const contentText = cleanText(message);
  const result = parseFacebookDomCandidate({
    containerId: scope.containerId,
    containerType: scope.containerType,
    containerName,
    contentText,
    candidateLinks: links.map((link) => link.href),
    timestampText: timestamp?.getAttribute('aria-label') ?? timestamp?.textContent?.trim() ?? null,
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
    add(readPost(message, scope, containerName, collectedAt));
  }
  for (const article of document.querySelectorAll(ARTICLE)) {
    if (events.length >= maxBatchSize) break;
    add(readComment(article, scope, containerName, collectedAt));
  }
  return events;
};
