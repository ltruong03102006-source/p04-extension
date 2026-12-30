import { describe, expect, it } from 'vitest';
import {
  resolveActiveZaloConversation,
  scanZaloMessageView,
  type ZaloDomElementLike,
  type ZaloDomRootLike,
} from '@/collectors/adapters/zalo';

const createMockElement = (options: {
  tagName?: string;
  id?: string;
  textContent?: string | null;
  attributes?: Record<string, string>;
  closestMatches?: readonly string[];
  queryMap?: Record<string, ZaloDomElementLike | null>;
  queryAllMap?: Record<string, readonly ZaloDomElementLike[]>;
}): ZaloDomElementLike => {
  const attributes = options.attributes ?? {};
  const closestMatches = new Set(options.closestMatches ?? []);
  const queryMap = options.queryMap ?? {};
  const queryAllMap = options.queryAllMap ?? {};
  return {
    tagName: options.tagName ?? 'DIV',
    id: options.id ?? '',
    textContent: options.textContent ?? null,
    getAttribute: (name: string) => attributes[name] ?? null,
    querySelector: (selector: string) => queryMap[selector] ?? null,
    querySelectorAll: (selector: string) => queryAllMap[selector] ?? [],
    closest: (selector: string) => (closestMatches.has(selector) ? null : null),
  };
};

const createMockElementWithClosest = (options: {
  tagName?: string;
  id?: string;
  textContent?: string | null;
  attributes?: Record<string, string>;
  closestMatches?: readonly string[];
  queryMap?: Record<string, ZaloDomElementLike | null>;
  queryAllMap?: Record<string, readonly ZaloDomElementLike[]>;
}): ZaloDomElementLike => {
  const base = createMockElement(options);
  const closestMatches = new Set(options.closestMatches ?? []);
  return {
    ...base,
    closest: (selector: string) => (closestMatches.has(selector) ? base : null),
  };
};

describe('scanZaloMessageView', () => {
  it('returns empty non-persistent result when message view is missing', () => {
    const root: ZaloDomRootLike = {
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const result = scanZaloMessageView(root);
    expect(result.activeConversationSelected).toBe(false);
    expect(result.persistenceAllowed).toBe(false);
    expect(result.isGroupVerified).toBe(false);
    expect(result.conversationType).toBe('unknown');
    expect(result.diagnosticReason).toBe('ZALO_GROUP_IDENTITY_UNVERIFIED');
    expect(result.candidates).toEqual([]);
  });

  it('extracts text fragments and excludes sender, reaction, and preview time', () => {
    const text1 = createMockElementWithClosest({
      tagName: 'SPAN',
      textContent: 'Cập nhật thị trường',
    });
    const text2 = createMockElementWithClosest({
      tagName: 'SPAN',
      textContent: 'VN-Index tăng nhẹ',
    });
    const senderText = createMockElementWithClosest({
      tagName: 'SPAN',
      textContent: 'Nguyễn Văn A',
      closestMatches: ['.message-sender-name-wrapper'],
    });
    const reactionText = createMockElementWithClosest({
      tagName: 'SPAN',
      textContent: '👍 5',
      closestMatches: ['.message-reaction-container'],
    });
    const previewTimeText = createMockElementWithClosest({
      tagName: 'SPAN',
      textContent: '10:30',
      closestMatches: ['.preview-time'],
    });

    const container = createMockElementWithClosest({
      id: 'msg-container-000000001',
      attributes: {
        id: 'msg-container-000000001',
        'data-id': 'repeated-nested-id',
      },
      queryMap: {
        '.message-sender-name-wrapper': senderText,
        '.card-send-time__sendTime': createMockElementWithClosest({
          textContent: '09:15',
        }),
        '.message-reaction-container': reactionText,
      },
      queryAllMap: {
        'span.text': [text1, text2, senderText, reactionText, previewTimeText],
      },
    });

    const messageView = createMockElementWithClosest({
      queryAllMap: {
        '.chat-message.chat-message-v2': [container],
      },
    });

    const root: ZaloDomRootLike = {
      querySelector: (selector: string) => {
        if (selector === '.conv-item.selected') {
          return createMockElementWithClosest({ textContent: 'Nhóm CK' });
        }
        if (selector === '.message-view__scroll__inner') {
          return messageView;
        }
        return null;
      },
      querySelectorAll: () => [],
    };

    const result = scanZaloMessageView(root);
    expect(result.activeConversationSelected).toBe(true);
    expect(result.persistenceAllowed).toBe(false);
    expect(result.isGroupVerified).toBe(false);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toEqual({
      externalMessageId: 'msg-container-000000001',
      textFragments: ['Cập nhật thị trường', 'VN-Index tăng nhẹ'],
      content: 'Cập nhật thị trường\nVN-Index tăng nhẹ',
      senderName: 'Nguyễn Văn A',
      rawSendTime: '09:15',
      publishedAt: null,
      hasReaction: true,
      identityConfidence: 'unverified',
    });
  });

  it('tracks missing message IDs and keeps same content with different IDs separate', () => {
    const createMsg = (id: string, text: string): ZaloDomElementLike =>
      createMockElementWithClosest({
        id,
        attributes: { id, 'data-id': 'same-nested-data-id' },
        queryAllMap: {
          'span.text': [createMockElementWithClosest({ textContent: text })],
        },
      });

    const msg1 = createMsg('container-id-1', 'Xin chào');
    const msg2 = createMsg('container-id-2', 'Xin chào');
    const missingIdMsg = createMsg('', 'Không có ID');

    const messageView = createMockElementWithClosest({
      queryAllMap: {
        '.chat-message.chat-message-v2': [msg1, msg2, missingIdMsg],
      },
    });

    const root: ZaloDomRootLike = {
      querySelector: (selector: string) =>
        selector === '.message-view__scroll' ? messageView : null,
      querySelectorAll: () => [],
    };

    const result = scanZaloMessageView(root);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0]?.externalMessageId).toBe('container-id-1');
    expect(result.candidates[1]?.externalMessageId).toBe('container-id-2');
    expect(result.candidates[2]?.externalMessageId).toBeNull();
    expect(result.unresolvedIdentityCount).toBe(1);
    expect(result.candidates[0]?.publishedAt).toBeNull();
  });

  it('resolves active conversation anim-data-id from closest .msg-item[anim-data-id] ancestor', () => {
    const msgItem = createMockElementWithClosest({
      attributes: {
        'data-id': 'div_TabMsg_ThrdChItem',
        'anim-data-id': 'g2690785820004775241',
      },
    });
    const selected: ZaloDomElementLike = {
      tagName: 'DIV',
      id: '',
      textContent: 'Nhóm Trùng Tên',
      getAttribute: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: (selector: string) =>
        selector === '.msg-item[anim-data-id]' ? msgItem : null,
    };
    const root: ZaloDomRootLike = {
      querySelector: (selector: string) =>
        selector === '.conv-item.selected' ? selected : null,
      querySelectorAll: () => [],
    };
    expect(resolveActiveZaloConversation(root)).toEqual({
      activeConversationSelected: true,
      conversationId: 'g2690785820004775241',
    });
  });

  it('returns null conversationId when .msg-item[anim-data-id] ancestor is missing', () => {
    const selected = createMockElementWithClosest({
      textContent: 'Nhóm Không Có ID',
    });
    const root: ZaloDomRootLike = {
      querySelector: (selector: string) =>
        selector === '.conv-item.selected' ? selected : null,
      querySelectorAll: () => [],
    };
    expect(resolveActiveZaloConversation(root)).toEqual({
      activeConversationSelected: true,
      conversationId: null,
    });
  });
});
