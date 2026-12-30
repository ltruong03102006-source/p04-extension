import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import {
  compareZaloMessageIdentities,
  createZaloVerificationSnapshot,
  evaluateZaloProductionReadiness,
  normalizeZaloDomCandidate,
  normalizeZaloGroupMessage,
  scanZaloMessageView,
  ZaloProductionController,
  type ZaloDomRootLike,
  type ZaloDomElementLike,
  type ZaloReadinessInput,
} from '@/collectors/adapters/zalo';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor } from '@/collectors/social';
import {
  FinancialCollectorDatabase, initializeDatabase, closeDatabase,
  RecordPersistenceService, DexieSocialQuarantineRepository,
} from '@/persistence';
import { WebCryptoHashService } from '@/infrastructure/crypto';

const runtime = vi.hoisted(() => {
  const lifecycle: { main?: () => void } = {};
  return { lifecycle, send: vi.fn(async (message: unknown) => {
    if(message!==null&&typeof message==='object'&&'type' in message&&message.type==='social.zalo_scope') return {ok:true,scope:{containerId:'g123',displayName:'Fixture'}};
    return {ok:true};
  }), addListener:vi.fn(), removeListener:vi.fn() };
});
vi.mock('wxt/browser', () => ({ browser: { runtime: { id:'fixture-ext',sendMessage: runtime.send,onMessage:{addListener:runtime.addListener,removeListener:runtime.removeListener} } } }));
vi.mock('wxt/utils/define-content-script', () => ({
  defineContentScript: (options: { main: () => void }) => {
    runtime.lifecycle.main = options.main;
    return options;
  },
}));
import '@/entrypoints/zalo.content';

const now = '2026-12-30T00:00:00.000Z';
const ready: ZaloReadinessInput = {
  groupIdentityStatus: 'PASSED', messageIdentityStatus: 'PASSED',
  conversationTypeStatus: 'PASSED', conversationType: 'group',
  conversationSwitchingStatus: 'PASSED', timestampStatus: 'PASSED',
  hasAuthorizedGroupConfig: true, hasRequiredPermissions: true,
};

const snapshot = (group: string, ids: string[], missingIdCount = 0, scenario: 'baseline' | 'reload' = 'reload') =>
  createZaloVerificationSnapshot({
    sessionId: 'fixture', conversationFingerprint: group,
    messageFingerprints: ids, missingIdCount, capturedAt: now, scenario,
  });

const wrap = (e: Element): ZaloDomElementLike => ({
  tagName: e.tagName, id: e.id, textContent: e.textContent,
  getAttribute: (name) => e.getAttribute(name),
  querySelector: (selector) => {
    const found = e.querySelector(selector);
    return found ? wrap(found) : null;
  },
  querySelectorAll: (selector) => Array.from(e.querySelectorAll(selector)).map(wrap),
  closest: (selector) => {
    const found = e.closest(selector);
    return found ? wrap(found) : null;
  },
});

const wrapDoc = (doc: Document): ZaloDomRootLike => ({
  querySelector: (selector) => {
    const found = doc.querySelector(selector);
    return found ? wrap(found) : null;
  },
  querySelectorAll: (selector) => Array.from(doc.querySelectorAll(selector)).map(wrap),
});

const html = (groupId = 'g123', time = '09:15') =>
  '<html><body><div class="msg-item" anim-data-id="' + groupId + '"><div class="conv-item selected">Fixture</div></div>' +
  '<div class="message-view__scroll"><div class="message-view__scroll__inner"><div class="block-date">30/12/2026</div>' +
  '<div class="chat-message chat-message-v2" id="msg-42"><span class="text">VCB</span><span class="card-send-time__sendTime">' + time +
  '</span></div></div></div></body></html>';

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  runtime.send.mockClear();
});

describe('Phase 4 Zalo identity and persistence regression', () => {
  it('rejects identical message IDs from different conversations', () => {
    expect(compareZaloMessageIdentities(snapshot('group-a', ['42'], 0, 'baseline'), snapshot('group-b', ['42']))).toMatchObject({ status: 'FAILED', overlapCount: 0 });
    expect(compareZaloMessageIdentities(snapshot('group-a', ['42'], 0, 'baseline'), snapshot('group-a', ['42', '43']))).toMatchObject({ status: 'PASSED', overlapCount: 1 });
  });

  it('does not verify duplicated fingerprints or missing IDs', () => {
    expect(compareZaloMessageIdentities(snapshot('group-a', ['42', '42'], 0, 'baseline'), snapshot('group-a', ['42']))).toMatchObject({ status: 'FAILED' });
    expect(compareZaloMessageIdentities(snapshot('group-a', ['42', ' '], 0, 'baseline'), snapshot('group-a', ['42']))).toMatchObject({ status: 'INCONCLUSIVE' });
    expect(compareZaloMessageIdentities(snapshot('group-a', ['42'], 1, 'baseline'), snapshot('group-a', ['42']))).toMatchObject({ status: 'INCONCLUSIVE' });
  });

  it('requires new authorization and evidence on every changed conversation', () => {
    const controller = new ZaloProductionController();
    const started = controller.activate({ enabled: true, groupId: 'group-a', readiness: ready });
    const changed = controller.switchConversation('unapproved-group');
    expect(changed).toMatchObject({ activated: false, activeGroupId: null, state: 'waiting_for_authorized_group' });
    expect(controller.isEventGenerationCurrent(started.generation, 'group-a')).toBe(false);
    expect(controller.isEventGenerationCurrent(changed.generation, 'unapproved-group')).toBe(false);
    expect(controller.activate({ enabled: true, groupId: 'unapproved-group', readiness: { ...ready, hasAuthorizedGroupConfig: false } }).activated).toBe(false);
    const verified = controller.activate({ enabled: true, groupId: 'group-b', readiness: ready });
    expect(controller.isEventGenerationCurrent(verified.generation, 'group-b')).toBe(true);
    controller.deactivate();
    expect(controller.switchConversation('group-c').state).toBe('disabled');
  });

  it('normalizes messages only when a group conversation and stable message IDs are present', () => {
    const scan = scanZaloMessageView(wrapDoc(parseHTML(html()).document));
    const item = scan.candidates[0];
    if (!item) throw new Error('Expected diagnostic fixture');
    expect(scan).toMatchObject({ groupId: 'g123', conversationType: 'group', isGroupVerified: true, persistenceAllowed: true });
    expect(item.publishedAt).toBeNull();
    expect(item.identityConfidence).toBe('high');
    expect(normalizeZaloDomCandidate(item, scan.groupId, scan.groupName, now)).toMatchObject({
      source: 'zalo', containerId: 'g123', externalId: 'msg-42', collectionMethod: 'dom',
    });
  });

  it('does not authorize non-group IDs or messages without stable IDs', () => {
    const privateScan = scanZaloMessageView(wrapDoc(parseHTML(html('12345')).document));
    expect(privateScan).toMatchObject({ conversationType: 'private', isGroupVerified: false, persistenceAllowed: false });
    expect(normalizeZaloDomCandidate(privateScan.candidates[0]!, privateScan.groupId, privateScan.groupName, now)).toBeNull();
  });

  it.each(['99:99', '24:00', '12:60', '7:90'])('does not expose impossible send time %s', (time) => {
    const scan = scanZaloMessageView(wrapDoc(parseHTML(html('g123', time)).document));
    expect(scan.candidates[0]?.rawSendTime).toBeNull();
    expect(scan.candidates[0]?.publishedAt).toBeNull();
  });

  it('keeps visible time without inventing a full timestamp and blocks known timestamp failure', () => {
    const scan = scanZaloMessageView(wrapDoc(parseHTML(html('g123', '9:15')).document));
    expect(scan.candidates[0]).toMatchObject({ rawSendTime: '9:15', publishedAt: null });
    expect(evaluateZaloProductionReadiness({ ...ready, timestampStatus: 'FAILED' }).state).toBe('BLOCKED');
    expect(evaluateZaloProductionReadiness({ ...ready, conversationType: 'private' }).state).toBe('BLOCKED');
  });

  it('persists Zalo records and outbox events for an explicitly authorized group', async () => {
    const db = new FinancialCollectorDatabase('phase4-zalo-regression-isolated');
    await initializeDatabase(db);
    try {
      const registry = new AuthorizedSocialTargetRegistry();
      registry.register({
        source: 'zalo', containerId: 'g123', containerType: 'group', displayName: 'Fixture',
        enabled: true, scopeVerified: true, preferredMethod: 'dom',
        permissionStatus: 'authorized', collectionStatus: 'ready',
      });
      const record = normalizeZaloGroupMessage({
        externalMessageId: 'msg-42', groupId: 'g123', groupName: 'Fixture', content: 'VCB',
        publishedAt: null, updatedAt: null, replyToMessageId: null, sharedLinks: [], hasMedia: false,
      }, { collectedAt: now, selectorProfile: 'synthetic' });
      if (!record) throw new Error('Expected synthetic normalized record');
      const hashService = new WebCryptoHashService();
      const ingestor = new BoundedSocialEventIngestor({
        targetRegistry: registry, persistence: new RecordPersistenceService({ db, hashService }),
        quarantine: new DexieSocialQuarantineRepository(db, hashService),
      });
      const result = await ingestor.ingest([record], 'zalo', 'dom', now, 'g123');
      expect(result.acceptedCount).toBe(1);
      expect(await db.records.count()).toBe(1);
      expect(await db.outbox.count()).toBe(1);
      expect(await db.socialQuarantine.count()).toBe(0);
    } finally {
      closeDatabase(db);
      await FinancialCollectorDatabase.delete(db.name);
    }
  });

  it('sends a bounded production batch for a verified group conversation', async () => {
    const { window, document } = parseHTML(html());
    Object.defineProperty(window, 'location', { value: { href: 'https://chat.zalo.me/' }, configurable: true });
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('MutationObserver', window.MutationObserver);
    vi.useFakeTimers();
    if (!runtime.lifecycle.main) throw new Error('Expected content script registration');
    runtime.lifecycle.main();
    cleanup = () => window.dispatchEvent(new window.Event('pagehide'));
    await vi.advanceTimersByTimeAsync(1600);
    expect(runtime.send).toHaveBeenCalledTimes(2);
    expect(runtime.send.mock.calls[0]?.[0]).toMatchObject({type:'social.zalo_scope',containerId:'g123'});
    expect(runtime.send.mock.calls[1]?.[0]).toMatchObject({
      type: 'social.dom_events', payload: { source: 'zalo', containerId: 'g123' },
    });
  });
});
