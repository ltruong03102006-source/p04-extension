import { describe, expect, it } from 'vitest';
import {
  FACEBOOK_VERIFIED_CONTENT_SELECTORS,
  FACEBOOK_VIRTUALIZED_ATTR,
  dedupeElementsByIdentity,
  isCommentPermalink,
  parseFacebookDomCandidate,
  resolveFacebookPostIdentityFromLinks,
} from '@/collectors/adapters/facebook';

const COLLECTED_AT = '2026-12-29T08:36:00.000Z';

describe('Phase 9.4.2 Facebook DOM parser (synthetic fixtures)', () => {
  it('exposes verified content selectors and deduplicates overlapping element references', () => {
    expect(FACEBOOK_VERIFIED_CONTENT_SELECTORS).toEqual([
      '[data-ad-preview="message"]',
      '[data-ad-comet-preview="message"]',
    ]);
    expect(FACEBOOK_VIRTUALIZED_ATTR).toBe('data-virtualized');

    const sharedNode = { id: 'msg-1' };
    const otherNode = { id: 'msg-2' };
    expect(dedupeElementsByIdentity([sharedNode, sharedNode, otherNode])).toEqual([
      sharedNode,
      otherNode,
    ]);
  });

  it('never uses comment_id or reply_comment_id links as Post ID and rejects ambiguous links', () => {
    expect(
      isCommentPermalink(
        'https://www.facebook.com/groups/123/posts/456/?comment_id=999',
      ),
    ).toBe(true);
    expect(
      isCommentPermalink(
        'https://www.facebook.com/groups/123/posts/456/?reply_comment_id=888',
      ),
    ).toBe(true);

    expect(
      resolveFacebookPostIdentityFromLinks([
        'https://www.facebook.com/groups/123/posts/456/?comment_id=999',
        'https://www.facebook.com/groups/123/posts/456/?reply_comment_id=888',
      ]),
    ).toEqual({
      status: 'resolved',
      postId: '456',
      permalink: 'https://www.facebook.com/groups/123/posts/456/',
    });

    expect(
      resolveFacebookPostIdentityFromLinks([
        'https://www.facebook.com/groups/123/?comment_id=999',
      ]),
    ).toEqual({
      status: 'unresolved',
      reason: 'comment_only',
    });

    expect(
      resolveFacebookPostIdentityFromLinks([
        'https://www.facebook.com/groups/123/posts/111/',
        'https://www.facebook.com/groups/123/posts/222/',
      ]),
    ).toEqual({
      status: 'unresolved',
      reason: 'ambiguous',
    });

    expect(
      resolveFacebookPostIdentityFromLinks([
        'https://www.facebook.com/groups/123/posts/456/?__cft__=tracking',
        'https://www.facebook.com/groups/123/posts/456/?comment_id=999',
      ]),
    ).toEqual({
      status: 'resolved',
      postId: '456',
      permalink: 'https://www.facebook.com/groups/123/posts/456/',
    });
  });

  it('skips placeholders, missing content, ambiguous containers, and unresolved identity', () => {
    expect(
      parseFacebookDomCandidate({
        containerId: '123',
        containerType: 'group',
        containerName: 'Nhóm test',
        contentText: 'Synthetic fixture',
        candidateLinks: ['https://www.facebook.com/groups/123/posts/456/'],
        messageElementCount: 1,
        isPlaceholder: true,
        isVirtualizedBoundary: true,
        hasMedia: false,
        collectedAt: COLLECTED_AT,
      }),
    ).toEqual({ status: 'skipped', reason: 'placeholder' });

    expect(
      parseFacebookDomCandidate({
        containerId: '123',
        containerType: 'group',
        containerName: 'Nhóm test',
        contentText: '   ',
        candidateLinks: ['https://www.facebook.com/groups/123/posts/456/'],
        messageElementCount: 1,
        isPlaceholder: false,
        isVirtualizedBoundary: true,
        hasMedia: false,
        collectedAt: COLLECTED_AT,
      }),
    ).toEqual({ status: 'skipped', reason: 'missing_content' });

    expect(
      parseFacebookDomCandidate({
        containerId: '123',
        containerType: 'group',
        containerName: 'Nhóm test',
        contentText: 'Two messages inside one container',
        candidateLinks: ['https://www.facebook.com/groups/123/posts/456/'],
        messageElementCount: 2,
        isPlaceholder: false,
        isVirtualizedBoundary: true,
        hasMedia: false,
        collectedAt: COLLECTED_AT,
      }),
    ).toEqual({ status: 'skipped', reason: 'ambiguous_container' });

    expect(
      parseFacebookDomCandidate({
        containerId: '123',
        containerType: 'group',
        containerName: 'Nhóm test',
        contentText: 'Comment only links',
        candidateLinks: [
          'https://www.facebook.com/groups/123/?comment_id=999',
        ],
        messageElementCount: 1,
        isPlaceholder: false,
        isVirtualizedBoundary: true,
        hasMedia: false,
        collectedAt: COLLECTED_AT,
      }),
    ).toEqual({
      status: 'skipped',
      reason: 'unresolved_identity',
      identityReason: 'comment_only',
    });
  });

  it('parses valid virtualized post candidate without inventing timestamps or engagement counts', () => {
    const res = parseFacebookDomCandidate({
      containerId: '123',
      containerType: 'group',
      containerName: 'Nhóm Chứng Khoán',
      contentText: 'Nội dung mẫu 94 ký tự từ fixture khảo sát DOM Facebook Web.',
      candidateLinks: [
        'https://www.facebook.com/groups/123/posts/456/?__tn__=tracking',
        'https://www.facebook.com/groups/123/posts/456/?comment_id=999',
      ],
      messageElementCount: 1,
      isPlaceholder: false,
      isVirtualizedBoundary: true,
      hasMedia: false,
      collectedAt: COLLECTED_AT,
    });

    expect(res.status).toBe('parsed');
    if (res.status === 'parsed') {
      expect(res.record.id).toBe('facebook:post:123:456');
      expect(res.record.publishedAt).toBeNull();
      expect(res.record.metadata['reactionCount']).toBeNull();
      expect(res.record.metadata['commentCount']).toBeNull();
      expect(res.record.metadata['shareCount']).toBeNull();
      expect(res.record.metadata['timestampVerified']).toBe(false);
      expect(res.record.metadata['virtualizedBoundary']).toBe(true);
    }
  });
});
