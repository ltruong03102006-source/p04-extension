import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import {
  parseFacebookDomCandidate,
  parseFacebookDomComment,
  parseFacebookTimestamp,
  resolveFacebookScope,
} from '@/collectors/adapters/facebook';
import { verifySocialDomScope } from '@/infrastructure/browser/social-dom-scope';
import { readFacebookDomEvents } from '@/infrastructure/browser/facebook-dom-reader';
import { SocialDataQualityGate } from '@/collectors/social';
import { getFacebookRecordLink,parseFacebookPermalinkIdentity } from '@/core/contracts/facebook-provenance';
import { toFinancialRecordFromSocial,isVerifiedDeliveryRecord } from '@/core/contracts';

const collectedAt = '2026-12-30T00:00:00.000Z';
const pageUrl = 'https://www.facebook.com/groups/123';
const postLink = pageUrl + '/posts/456/';
const commentLink = postLink + '?comment_id=789';
const scope = { status: 'verified', containerId: '123', containerType: 'group' } as const;
const groupInput = {
  containerId: '123', containerType: 'group' as const, containerName: 'Fixture',
  contentText: 'VCB', messageElementCount: 1, isPlaceholder: false,
  isVirtualizedBoundary: false, hasMedia: false, collectedAt,
};

const scan = (html: string, sentIds: ReadonlySet<string> = new Set<string>(), limit = 25) => {
  const { document } = parseHTML('<html><head><title>Fixture</title></head><body>' + html + '</body></html>');
  return readFacebookDomEvents(document, scope, collectedAt, sentIds, limit);
};

describe('Phase 3 Facebook DOM and scope regression', () => {
  it('collects a normal text post with permalink outside its content and preserves only the body', () => {
    const html = '<div role="article"><a href="' + postLink + '" aria-label="2026-12-29T00:00:00Z">time</a><div data-ad-preview="message">VCB rises<div role="button">See more</div></div></div>';
    const events = scan(html);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'facebook:post:123:456', content: 'VCB rises', publishedAt: '2026-12-29T00:00:00.000Z' });
    expect(scan(html, new Set(['facebook:post:123:456']))).toEqual([]);
  });

  it('ignores a link in the post body as identity and does not use a nested comment permalink', () => {
    const html = '<div role="article"><div data-ad-preview="message">Text <a href="' + postLink + '">Another post</a></div><div role="article"><a href="' + commentLink + '">time</a><div dir="auto">Comment</div></div></div>';
    expect(scan(html)).toMatchObject([{ type: 'comment', content: 'Comment' }]);
  });

  it('preserves a verified media-only post and never turns its embedded comment link into a comment', () => {
    const media = '<div role="article"><a href="' + postLink + '">time</a><div data-ad-preview="message"><img src="https://example.test/image.jpg"></div></div>';
    expect(scan(media)).toMatchObject([{ type: 'post', content: null, metadata: { hasMedia: true } }]);
    const linked = '<div role="article"><a href="' + postLink + '">time</a><div data-ad-preview="message"><div dir="auto">Post <a href="' + commentLink + '">linked comment</a></div></div></div>';
    expect(scan(linked).map((record) => record.type)).toEqual(['post']);
  });

  it('keeps parent post text out of a nested comment and sends the comment only once', () => {
    const html = '<div role="article"><div dir="auto">Parent post text</div><div role="article"><a href="' + commentLink + '">time</a><div dir="auto">Real comment</div></div></div>';
    expect(scan(html).map((record) => record.content)).toEqual(['Real comment']);
  });

  it('does not include displayed author or action controls in comment body', () => {
    const html = '<div role="article"><a href="' + commentLink + '">time</a><a href="https://www.facebook.com/testperson"><div dir="auto">Author Name</div></a><div dir="auto">Real comment<span role="button">Reply</span></div><div role="button"><div dir="auto">Like</div></div></div>';
    expect(scan(html).map((record) => record.content)).toEqual(['Real comment']);
  });

  it('keeps nested replies and parent comments independent and stable', () => {
    const html = '<div role="article"><a href="' + commentLink + '">time</a><div dir="auto">Parent comment</div><div role="article"><a href="' + commentLink + '&reply_comment_id=790">time</a><div dir="auto">Reply content</div></div></div>';
    const events = scan(html);
    expect(events.map((record) => [record.id, record.content, record.parentId])).toEqual([
      ['facebook:comment:123:789', 'Parent comment', 'facebook:post:123:456'],
      ['facebook:comment:123:790', 'Reply content', 'facebook:comment:123:789'],
    ]);
    expect(scan(html, new Set(), 1)).toHaveLength(1);
  });

  it('passes real parser comment and reply output through the background identity guard', () => {
    const html = '<div role="article"><a href="' + commentLink + '&tracking=secret">time</a><div dir="auto">Real comment</div><div role="article"><a href="' + commentLink + '&reply_comment_id=790">time</a><div dir="auto">Real reply</div></div></div>';
    const events = scan(html);
    expect(events.map((record) => record.sourceUrl)).toEqual([commentLink, commentLink + '&reply_comment_id=790']);
    const sender = { id: 'fixture', tab: { id: 1 }, url: pageUrl };
    expect(verifySocialDomScope({ source: 'facebook', containerId: '123', pageUrl, events }, sender, 'fixture')).toMatchObject({ containerId: '123' });
    expect(events.every((record) => new SocialDataQualityGate().evaluate(record, { source: 'facebook', scopeId: '123', runId: 'fixture', evaluatedAt: collectedAt }).decision === 'accepted')).toBe(true);
    const first = events[0];
    if (!first) throw new Error('missing comment');
    expect(verifySocialDomScope({ source: 'facebook', containerId: '123', pageUrl, events: [{ ...first, sourceUrl: postLink }] }, sender, 'fixture')).toBeNull();
  });

  it('rejects an outside-group post or comment even if the claimed record scope is authorized', () => {
    const other = 'https://www.facebook.com/groups/999/posts/456/';
    expect(parseFacebookDomCandidate({ ...groupInput, candidateLinks: [other] })).toMatchObject({ status: 'skipped', reason: 'scope_mismatch' });
    expect(parseFacebookDomComment({
      containerId: '123', containerName: 'Fixture', commentPermalink: other + '?comment_id=789',
      contentText: 'Real comment', ariaLabel: null, collectedAt,
    })).toBeNull();
    expect(scan('<div role="article"><a href="' + other + '">time</a><div data-ad-preview="message">Outside</div></div>')).toEqual([]);
    const sender = { id: 'fixture', tab: { id: 1 }, url: pageUrl };
    const payload = { source: 'facebook', containerId: '123', pageUrl,
      events: [{ source: 'facebook', containerId: '123', collectionMethod: 'dom', sourceUrl: other }] } as const;
    expect(verifySocialDomScope(payload, sender, 'fixture')).toBeNull();
    expect(verifySocialDomScope({ ...payload, events: [{ ...payload.events[0], sourceUrl: postLink }] }, sender, 'fixture')).toMatchObject({ containerId: '123', containerType: 'group' });
  });

  it('shares the same verified numeric page scope between content parser and background', () => {
    const page = 'https://www.facebook.com/pages/Test/456';
    const sourceUrl = page + '/posts/789';
    expect(resolveFacebookScope(page)).toMatchObject({ status: 'verified', containerId: '456', containerType: 'page' });
    expect(verifySocialDomScope({
      source: 'facebook', containerId: '456', pageUrl: page,
      events: [{ source: 'facebook', containerId: '456', collectionMethod: 'dom', sourceUrl }],
    }, { id: 'fixture', tab: { id: 1 }, url: page }, 'fixture')).toEqual({ containerId: '456', containerType: 'page' });
    expect(parseFacebookDomCandidate({ ...groupInput, containerId: '456', containerType: 'page', candidateLinks: [sourceUrl] })).toMatchObject({ status: 'parsed' });
  });

  it.each(['discover', 'FEED', 'create', 'search'])('does not verify reserved group route %s', (path) => {
    expect(resolveFacebookScope('https://www.facebook.com/groups/' + path)).not.toMatchObject({ status: 'verified' });
  });

  it.each(['31 tháng 2, 2025 lúc 10:23', '15 tháng 5, 2025 lúc 25:00', '2025-02-31T10:23:00Z', '2025-02-28T24:00:00Z', '15 tháng 5, 2025', '2 giờ trước'])(
    'leaves invalid or unverified timestamp %s unknown', (timestamp) => {
      expect(parseFacebookTimestamp(timestamp, Date.parse(collectedAt))).toBeNull();
    },
  );

  it('uses the actual detail URL as provenance only for a single matching post body',()=>{
    const detail=postLink+'?comment_id=789';
    const single=parseHTML('<html><body><div role="dialog"><div data-ad-preview="message">Visible detail</div></div></body></html>').document;
    const events=readFacebookDomEvents(single,scope,collectedAt,new Set(),25,undefined,'Fixture',detail);
    expect(events).toMatchObject([{externalId:'456',sourceUrl:postLink,content:'Visible detail'}]);
    expect(readFacebookDomEvents(single,scope,collectedAt,new Set(),25,undefined,'Fixture',pageUrl)).toHaveLength(0);
    const ambiguous=parseHTML('<div role="dialog"><div data-ad-preview="message">One</div><div data-ad-preview="message">Two</div></div>').document;
    expect(readFacebookDomEvents(ambiguous,scope,collectedAt,new Set(),25,undefined,'Fixture',detail)).toHaveLength(0);
  });

  it('reads exact timestamps from owned time links, not a comment body or a relative time',()=>{
    const events=scan('<div role="article"><a href="'+postLink+'"><time datetime="2026-12-29T18:00:00Z">2h</time></a><div data-ad-preview="message">Post</div><div role="article"><a href="'+commentLink+'" title="2026-12-29T19:35:00Z">1h</a><div dir="auto">Comment</div></div></div>');
    expect(events.map(record=>record.publishedAt)).toEqual(['2026-12-29T18:00:00.000Z','2026-12-29T19:35:00.000Z']);
  });

  it('stores a verified exact comment link, rejects wrong root or parent and rejects duplicate query IDs',()=>{
    const events=scan('<div role="article"><a href="'+commentLink+'">time</a><div dir="auto">Comment</div></div>');
    const event=events[0];
    if(!event)throw new Error('Missing comment');
    const record=toFinancialRecordFromSocial(event);
    expect(record.canonicalUrl).toBe(commentLink);
    expect(getFacebookRecordLink(record)).toMatchObject({postUrl:postLink,itemUrl:commentLink});
    const verified={...record,metadata:{...record.metadata,socialVerificationVersion:1,identityConfidence:'high',socialQualityDecision:'accepted',socialQualityPolicyVersion:2}};
    expect(isVerifiedDeliveryRecord(verified)).toBe(true);
    expect(isVerifiedDeliveryRecord({...verified,metadata:{...verified.metadata,rootId:'999'}})).toBe(false);
    const sender={id:'fixture',tab:{id:1},url:pageUrl};
    const payload={source:'facebook' as const,containerId:'123',pageUrl};
    expect(verifySocialDomScope({...payload,events:[{...event,rootId:'999'}]},sender,'fixture')).toBeNull();
    expect(verifySocialDomScope({...payload,events:[{...event,parentId:'facebook:post:123:999'}]},sender,'fixture')).toBeNull();
    expect(parseFacebookPermalinkIdentity(commentLink+'&comment_id=999')).toBeNull();
    expect(parseFacebookPermalinkIdentity(commentLink+'&reply_comment_id=789')).toBeNull();
  });

  it('preserves valid post and reply and never uses comment body text as its timestamp', () => {
    const result = parseFacebookDomCandidate({ ...groupInput, candidateLinks: [postLink] });
    expect(result.status).toBe('parsed');
    if (result.status === 'parsed') {
      expect(new SocialDataQualityGate().evaluate(result.record, { source: 'facebook', scopeId: '123', runId: 'fixture', evaluatedAt: collectedAt }).decision).toBe('accepted');
    }
    const reply = parseFacebookDomComment({
      containerId: '123', containerName: 'Fixture', commentPermalink: commentLink + '&reply_comment_id=790',
      contentText: '2026-12-29T00:00:00Z', ariaLabel: null, collectedAt,
    });
    expect(reply).toMatchObject({ id: 'facebook:comment:123:790', parentId: 'facebook:comment:123:789', rootId: '456', publishedAt: null });
  });
});
