import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { TelegramBotClient, TelegramPublicSourceAdapter, TelegramSourceAdapter } from '@/collectors/adapters/telegram';
import { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor } from '@/collectors/social';
import type { SocialSourceId } from '@/core/contracts';
import { TelegramSessionTokenStore } from '@/infrastructure/auth';
import { createFacebookMessageHandler } from '@/infrastructure/browser/facebook-handlers';
import { createTelegramMessageHandler } from '@/infrastructure/browser/telegram-handlers';
import { createZaloMessageHandler } from '@/infrastructure/browser/zalo-handlers';
import { verifySocialDomScope } from '@/infrastructure/browser/social-dom-scope';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository, DexieFinancialRecordRepository, DexieSettingsRepository,
  FinancialCollectorDatabase, RecordPersistenceService, closeDatabase, initializeDatabase,
} from '@/persistence';
import { COLLECTION_DESIRED_STATE_KEY } from '@/collectors/policies';

class MemoryTokenStore extends TelegramSessionTokenStore {
  override async getToken(): Promise<string> { return '123456:synthetic'; }
  override async hasToken(): Promise<boolean> { return true; }
}

const EXT_ID = 'phase1-scope-fixture';
const SENDER = { id: EXT_ID, url: 'chrome-extension://' + EXT_ID + '/sidepanel.html' };
const sources: readonly SocialSourceId[] = ['facebook', 'telegram', 'zalo'];
const dbs: FinancialCollectorDatabase[] = [];
let dbSeq = 0;

const setup = async (source: SocialSourceId) => {
  const db = new FinancialCollectorDatabase('test-phase1-scope-' + (++dbSeq));
  await initializeDatabase(db);
  dbs.push(db);
  const settings = new DexieSettingsRepository(db);
  const registry = new AuthorizedSocialTargetRegistry();
  const recordRepository = new DexieFinancialRecordRepository(db);
  const persistence = new RecordPersistenceService({ db, hashService: new WebCryptoHashService() });
  const immediateCollections: string[][] = [];
  let requests = 0;
  const createHandler = (targetRegistry: AuthorizedSocialTargetRegistry) => {
    const common = { extensionId: EXT_ID, targetRegistry, settingsRepository: settings, recordRepository, ensureDatabaseReady: () => initializeDatabase(db) };
    if (source === 'facebook') return createFacebookMessageHandler({
      ...common,
      requestImmediateCollection: async (containerIds) => { immediateCollections.push([...containerIds]); },
    });
    if (source === 'zalo') return createZaloMessageHandler(common);
    const tokenStore = new MemoryTokenStore();
    const client = new TelegramBotClient({ tokenProvider: tokenStore, fetchImpl: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
    } });
    const adapter = new TelegramSourceAdapter({
      client, targetRegistry, ingestor: new BoundedSocialEventIngestor({ targetRegistry, persistence }),
      checkpointRepository: new DexieCheckpointRepository(db),
    });
    return createTelegramMessageHandler({ ...common, tokenStore, client, adapter });
  };
  const handler = createHandler(registry);
  const add = (containerId: string, enabled = true) => handler({
    type: source + '.upsert_target',
    payload: { containerId, displayName: 'Synthetic group', enabled,
      ...(source !== 'zalo' ? { containerType: 'group' } : {}),
      ...(source === 'telegram' ? { preferredMethod: 'official-api' } : {}),
    },
  }, SENDER);
  const status = (handlerToUse = handler) => handlerToUse({ type: source + '.get_status' }, SENDER);
  return { settings, registry, handler, add, status, createHandler, requests: () => requests, immediateCollections: () => immediateCollections };
};
afterEach(async () => {
  for (const db of dbs.splice(0)) {
    closeDatabase(db);
    await FinancialCollectorDatabase.delete(db.name);
  }
});

describe('Phase 1 authorization scope regression', () => {
  it('requests an immediate Facebook scan after adding an approved target', async () => {
    const { add, immediateCollections } = await setup('facebook');
    await add('group-ready');
    expect(immediateCollections()).toEqual([['group-ready']]);
  });

  for (const source of sources) {
    it(source + ': new source ready but no implied target approval; preserves disable on edit and reload', async () => {
      const { registry, handler, add, status, createHandler, immediateCollections } = await setup(source);
      expect(await status()).toMatchObject({ ok: true, data: { enabled: true, targets: [] } });
      expect(registry.list(source)).toEqual([]);
      await handler({ type: source + '.set_enabled', payload: { enabled: false } }, SENDER);
      const groupId=source==='zalo'?'g123':'fixture-group';
      await add(groupId);
      expect(await status()).toMatchObject({ ok: true, data: { enabled: false, targets: [{ containerId: groupId, enabled: true }] } });
      const reloaded = new AuthorizedSocialTargetRegistry();
      expect(await status(createHandler(reloaded))).toMatchObject({ ok: true, data: { enabled: false } });
      expect(reloaded.isAuthorizedForMethod(source, groupId, source === 'telegram' ? 'official-api' : 'dom')).toBe(false);
      await handler({ type: source + '.set_enabled', payload: { enabled: true } }, SENDER);
      expect(registry.isAuthorizedForMethod(source, groupId, source === 'telegram' ? 'official-api' : 'dom')).toBe(true);
      if (source === 'facebook') expect(immediateCollections()).toEqual([['fixture-group']]);
    });

    it(source + ': editing a target cannot persist unrelated in-memory scope or resurrect a removed one', async () => {
      const { registry, handler, add, status, createHandler } = await setup(source);
      registry.register({ source, containerId: 'unrelated', containerType: 'group', displayName: 'Stale fixture', enabled: true,
        scopeVerified: true, preferredMethod: 'dom', permissionStatus: 'authorized', collectionStatus: 'ready' });
      const groupA=source==='zalo'?'g123':'fixture-a';
      const groupB=source==='zalo'?'g456':'fixture-b';
      await add(groupA);
      expect(await status()).toMatchObject({ ok: true, data: { targets: [{ containerId: groupA }] } });
      expect(registry.get(source, 'unrelated')).toBeNull();
      await handler({ type: source + '.remove_target', payload: { containerId: groupA } }, SENDER);
      await add(groupB);
      const reloaded = new AuthorizedSocialTargetRegistry();
      expect(await status(createHandler(reloaded))).toMatchObject({ ok: true, data: { targets: [{ containerId: groupB }] } });
      expect(reloaded.get(source, groupA)).toBeNull();
    });
  }

  it('rejects a Zalo private conversation ID instead of granting group authorization',async()=>{
    const {add,status}=await setup('zalo');
    expect(await add('12345')).toMatchObject({ok:false,error:{code:'ZALO_GROUP_IDENTITY_UNVERIFIED'}});
    expect(await status()).toMatchObject({ok:true,data:{targets:[]}});
  });

  it('rejects legacy persisted approvals; explicit Facebook approval is usable, restricted group stays restricted', async () => {
    const { settings, registry, add, status } = await setup('facebook');
    const legacy = { source: 'facebook', containerId: 'legacy-group', containerType: 'group', displayName: 'Legacy fixture', enabled: true,
      preferredMethod: 'dom', permissionStatus: 'authorized', collectionStatus: 'ready' };
    await settings.set('facebook.config', { enabled: true, targets: [legacy, {...legacy, containerId:'approved', scopeVerified:true}, {...legacy, containerId: 'restricted', permissionStatus: 'access_restricted'}], lastSuccessfulAt: null });
    await status();
    expect(registry.isAuthorizedForMethod('facebook', 'legacy-group', 'dom')).toBe(false);
    expect(registry.isAuthorizedForMethod('facebook', 'approved', 'dom')).toBe(true);
    await add('legacy-group');
    await add('restricted');
    expect(registry.isAuthorizedForMethod('facebook', 'legacy-group', 'dom')).toBe(true);
    expect(registry.isAuthorizedForMethod('facebook', 'restricted', 'dom')).toBe(false);
  });

  it('rejects Telegram bot calls without an approved target and when source is explicitly off', async () => {
    const { settings, handler, add, requests } = await setup('telegram');
    await settings.set(COLLECTION_DESIRED_STATE_KEY, 'running');
    expect(await handler({ type: 'telegram.run_now' }, SENDER)).toMatchObject({ ok: false, error: { code: 'SCOPE_NOT_ALLOWED' } });
    expect(requests()).toBe(0);
    await add('-1001');
    await handler({ type: 'telegram.set_enabled', payload: { enabled: false } }, SENDER);
    expect(await handler({ type: 'telegram.run_now' }, SENDER)).toMatchObject({ ok: false, error: { code: 'SOURCE_DISABLED' } });
    expect(requests()).toBe(0);
    await handler({ type: 'telegram.set_enabled', payload: { enabled: true } }, SENDER);
    expect(await handler({ type: 'telegram.run_now' }, SENDER)).toMatchObject({ ok: true });
    expect(requests()).toBe(1);
  });

  it('rejects cross-scope, cross-source, page/group mismatch and malformed Zalo DOM batches', () => {
    const event = { source: 'facebook', containerId: 'group-a', collectionMethod: 'dom', sourceUrl: 'https://www.facebook.com/groups/group-a/posts/456' } as const;
    const payload = { source: 'facebook', containerId: 'group-a', pageUrl: 'https://www.facebook.com/groups/group-a', events: [event] } as const;
    const sender = { id: EXT_ID, tab: { id: 42 }, url: payload.pageUrl };
    expect(verifySocialDomScope(payload, sender, EXT_ID)).toEqual({ containerId: 'group-a', containerType: 'group' });
    expect(verifySocialDomScope(payload, {...sender, url: 'https://www.facebook.com/groups/group-b'}, EXT_ID)).toBeNull();
    expect(verifySocialDomScope(payload, {...sender, url: 'https://www.facebook.com/group-a'}, EXT_ID)).toBeNull();
    expect(verifySocialDomScope({...payload, events: [event, {...event, containerId: 'group-b'}]}, sender, EXT_ID)).toBeNull();
    expect(verifySocialDomScope({...payload, events: [{...event, source: 'telegram'}]}, sender, EXT_ID)).toBeNull();
    expect(verifySocialDomScope({...payload, events: [{...event, collectionMethod: 'official-api'}]}, sender, EXT_ID)).toBeNull();

    const telegramEvent = { source: 'telegram', containerId: '-1001', collectionMethod: 'dom', sourceUrl: 'https://web.telegram.org/a/#-1001_42?msg=42' } as const;
    const telegram = { source: 'telegram', containerId: '-1001', pageUrl: 'https://web.telegram.org/a/#-1001_42', events: [telegramEvent] } as const;
    expect(verifySocialDomScope(telegram, {...sender, url: 'https://web.telegram.org/a/#-1001'}, EXT_ID)).toBeNull();
    const rootUrl='https://web.telegram.org/a/#-1001';
    expect(verifySocialDomScope({...telegram,pageUrl:rootUrl,events:[{...telegramEvent,sourceUrl:rootUrl+'?msg=42',externalId:'42'}]}, {...sender,url:rootUrl},EXT_ID)).not.toBeNull();
    expect(verifySocialDomScope(telegram, {...sender, url: 'https://web.telegram.org/a/#-1002'}, EXT_ID)).toBeNull();
    expect(verifySocialDomScope({ source: 'zalo', containerId: 'g1', pageUrl: 'https://chat.zalo.me', events: [{ source: 'zalo', containerId: 'g1', collectionMethod: 'dom', sourceUrl: null }] }, {...sender, url: 'https://chat.zalo.me'}, EXT_ID)).toEqual({ containerId: 'g1', containerType: 'group' });
    expect(verifySocialDomScope({ source: 'zalo', containerId: 'user-1', pageUrl: 'https://chat.zalo.me', events: [{ source: 'zalo', containerId: 'user-1', collectionMethod: 'dom', sourceUrl: null }] }, {...sender, url: 'https://chat.zalo.me'}, EXT_ID)).toBeNull();
  });

  it('never fetches Telegram Public without configured channels', async () => {
    let requests = 0;
    const adapter = new TelegramPublicSourceAdapter({ fetchImpl: async () => { requests++; return new Response(''); } });
    const result = await adapter.collect({ scopeId: 'mock-default', checkpoint: null, cursor: null, limit: 25, mode: 'incremental', signal: new AbortController().signal });
    expect(result.rawRecords).toEqual([]);
    expect(requests).toBe(0);
  });
});
