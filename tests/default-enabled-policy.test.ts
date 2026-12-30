import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_FACEBOOK_CONFIG } from '@/infrastructure/browser/facebook-handlers';
import { DEFAULT_TELEGRAM_CONFIG } from '@/infrastructure/browser/telegram-handlers';
import { DEFAULT_ZALO_CONFIG } from '@/infrastructure/browser/zalo-handlers';
import { createStructuredError } from '@/core/errors';
import {
  facebookStatusDataSchema,
  telegramStatusDataSchema,
  zaloStatusDataSchema,
} from '@/infrastructure/messaging';
import {
  getFacebookSourceStatus,
  getTelegramSourceStatus,
  getZaloSourceStatus,
} from '@/features/dashboard/models/social-source-status';
import {
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const dbs: FinancialCollectorDatabase[] = [];

afterEach(async () => {
  for (const db of dbs.splice(0)) {
    closeDatabase(db);
    await FinancialCollectorDatabase.delete(db.name);
  }
});

const target = (overrides: Record<string, unknown> = {}) => ({
  source: 'telegram',
  containerId: '-100123456',
  containerType: 'channel',
  displayName: 'Synthetic target',
  enabled: true,
  scopeVerified: true,
  preferredMethod: 'official-api',
  permissionStatus: 'authorized',
  collectionStatus: 'ready',
  ...overrides,
});

describe('Default enabled and manual opt-out policy', () => {
  it('defaults global and every social source to enabled without authorizing targets', () => {
    expect(DEFAULT_FACEBOOK_CONFIG).toMatchObject({ enabled: true, targets: [] });
    expect(DEFAULT_TELEGRAM_CONFIG).toMatchObject({ enabled: true, targets: [] });
    expect(DEFAULT_ZALO_CONFIG).toMatchObject({ enabled: true, targets: [] });

    const facebook = facebookStatusDataSchema.parse({
      enabled: true,
      officialApiStatus: 'unavailable',
      targets: [],
      recordCount: 0,
      lastSuccessfulAt: null,
      lastError: null,
    });
    const telegram = telegramStatusDataSchema.parse({
      enabled: true,
      methodPreference: 'hybrid',
      hasToken: false,
      apiConnectionState: 'not_configured',
      botName: null,
      botUsername: null,
      targets: [],
      recordCount: 0,
      messageCount: 0,
      postCount: 0,
      lastSuccessfulAt: null,
      lastError: null,
    });
    const zalo = zaloStatusDataSchema.parse({
      enabled: true,
      officialApiStatus: 'unavailable',
      domParserStatus: 'available',
      targets: [],
      recordCount: 0,
      lastSuccessfulAt: null,
      lastError: null,
    });

    expect(getFacebookSourceStatus(facebook, 'running')).toBe('not_configured');
    expect(getTelegramSourceStatus(telegram, 'running')).toBe('not_configured');
    expect(getZaloSourceStatus(zalo, 'running')).toBe('not_configured');
  });

  it('shows readiness blockers without changing the enabled preference', () => {
    const telegram = telegramStatusDataSchema.parse({
      enabled: true,
      methodPreference: 'official-api',
      hasToken: false,
      apiConnectionState: 'not_configured',
      botName: null,
      botUsername: null,
      targets: [target()],
      recordCount: 0,
      messageCount: 0,
      postCount: 0,
      lastSuccessfulAt: null,
      lastError: null,
    });
    const zalo = zaloStatusDataSchema.parse({
      enabled: true,
      officialApiStatus: 'unavailable',
      domParserStatus: 'available',
      targets: [target({ source: 'zalo', containerType: 'group', preferredMethod: 'dom', scopeVerified: false, permissionStatus: 'authorization_required' })],
      recordCount: 0,
      lastSuccessfulAt: null,
      lastError: null,
    });

    expect(getTelegramSourceStatus(telegram, 'running')).toBe('authentication_required');
    expect(getZaloSourceStatus(zalo, 'running')).toBe('verification_pending');
    expect(getTelegramSourceStatus({ ...telegram, enabled: false }, 'running')).toBe('disabled');
    expect(getTelegramSourceStatus(telegram, 'paused')).toBe('paused');
    expect(getTelegramSourceStatus({ ...telegram, lastError: createStructuredError({ code: 'NETWORK_FAILURE', category: 'NETWORK_ERROR', message: 'Synthetic failure', sourceId: 'telegram', retryable: true }) }, 'running')).toBe('error');
  });

  it('labels configured DOM sources without claiming the page is closed', () => {
    const facebook = facebookStatusDataSchema.parse({
      enabled: true, officialApiStatus: 'unavailable',
      targets: [target({ source: 'facebook', containerType: 'group', preferredMethod: 'dom' })],
      recordCount: 0, lastSuccessfulAt: null, lastError: null,
    });
    const telegram = telegramStatusDataSchema.parse({
      enabled: true, methodPreference: 'dom', hasToken: false,
      apiConnectionState: 'not_configured', botName: null, botUsername: null,
      targets: [target({ preferredMethod: 'dom' })], recordCount: 0,
      messageCount: 0, postCount: 0, lastSuccessfulAt: null, lastError: null,
    });
    expect(getFacebookSourceStatus(facebook, 'running')).toBe('dom_configured');
    expect(getTelegramSourceStatus(telegram, 'running')).toBe('dom_configured');
  });

  it('defaults newly registered source state to enabled and preserves a later manual opt-out', async () => {
    const db = new FinancialCollectorDatabase(`default-enabled-${Date.now()}`);
    await initializeDatabase(db);
    dbs.push(db);
    const repository = new DexieSourceStateRepository(db);
    const timestamp = '2026-12-30T00:00:00.000Z';

    expect((await repository.ensure('future-source', 'default', timestamp)).enabled).toBe(true);
    const source = await repository.get('future-source', 'default');
    if (!source) throw new Error('Expected created source state.');
    await repository.save({ ...source, enabled: false, status: 'disabled' });

    expect((await repository.ensure('future-source', 'default', timestamp, true)).enabled).toBe(false);
  });
});
