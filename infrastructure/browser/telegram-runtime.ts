import { z } from 'zod';
import { hasTelegramDomEvidence } from '@/core/contracts/telegram-provenance';
import { isLinkedDiscussionParent } from '@/collectors/social/social-quality-gate';
import { TelegramPublicSourceAdapter, type TelegramBotClient, type TelegramSourceAdapter } from '@/collectors/adapters/telegram';
import type { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor, SocialCollectionRunRecorder } from '@/collectors/social';
import type { AuthorizedSocialTarget, SocialCollectionMethod, SocialRecord } from '@/core/contracts';
import { createStructuredError, structuredErrorSchema, type StructuredError } from '@/core/errors';
import { COLLECTION_DESIRED_STATE_KEY, DEFAULT_COLLECTION_CONFIG, desiredCollectionStateSchema, type CollectionTrigger } from '@/collectors/policies';
import type { SettingsRepository } from '@/persistence';
import type { TelegramConfigPersisted, TelegramRunResultData } from '../messaging';

export const TELEGRAM_NEXT_POLL_KEY = 'telegram.next_poll_at';
export const TELEGRAM_LAST_SUCCESS_KEY = 'telegram.last_success_at';
const TELEGRAM_COOLDOWN_KEY = 'telegram.cooldown_until';

export const telegramMethodAllowed = (config: TelegramConfigPersisted, method: SocialCollectionMethod): boolean =>
  config.enabled && (config.methodPreference === 'hybrid' || config.methodPreference === method);

export const telegramAuthorizedTargets = (config: TelegramConfigPersisted): AuthorizedSocialTarget[] =>
  config.targets.filter((target) => target.source === 'telegram' && telegramMethodAllowed(config, target.preferredMethod) &&
    (target.containerType !== 'thread' || config.targets.some((parent) => parent.source === 'telegram' && parent.containerType === 'channel' && parent.containerId === target.parentContainerId && parent.enabled && parent.scopeVerified && parent.permissionStatus === 'authorized' && parent.preferredMethod === 'dom')));

export const telegramRecordAllowed = (config: TelegramConfigPersisted, record: SocialRecord): boolean =>
  telegramMethodAllowed(config, record.collectionMethod) &&
  (record.collectionMethod !== 'dom' || hasTelegramDomEvidence({
    externalId: record.externalId,
    metadata: { ...record.metadata, containerId: record.containerId, sourceUrl: record.sourceUrl },
  })) &&
  telegramAuthorizedTargets(config).some((target) =>
    target.containerId === record.containerId && target.enabled && target.scopeVerified &&
    target.permissionStatus === 'authorized' && target.preferredMethod === record.collectionMethod &&
    (record.collectionMethod !== 'public-preview' ||
      (target.containerType === 'channel' && typeof record.metadata['publicChannelUsername'] === 'string' &&
        config.publicChannelUsernames?.[target.containerId] === record.metadata['publicChannelUsername'])) &&
    (target.containerType !== 'group' || record.type !== 'post') &&
    (target.containerType !== 'channel' || record.type === 'post') &&
    (target.containerType !== 'group' || record.collectionMethod !== 'dom' || record.type === 'message') &&
    (target.containerType !== 'thread' ||
      (isLinkedDiscussionParent(record) && record.metadata['relatedContainerId'] === target.parentContainerId && record.rootId === target.parentExternalId &&
        record.sourceUrl !== null && record.sourceUrl.startsWith('https://web.telegram.org/a/#' + target.containerId + '?msg=') &&
        record.sourceUrl.endsWith('?msg=' + record.externalId))) &&
    (target.containerType === 'thread' || record.metadata['relatedContainerId'] === undefined)
  );

export const normalizeTelegramPublicUsername = (value: string): string | null => {
  const username = value.trim().replace(/^@/, '').toLowerCase();
  return /^[a-z][a-z0-9_]{3,31}$/.test(username) ? username : null;
};

const runtimeError = (code: string, message: string): StructuredError =>
  createStructuredError({code, message, category: 'PERMISSION_DENIED', sourceId: 'telegram', retryable: false});

export const verifyTelegramPublicPeer = async (client: TelegramBotClient, username: string, signal?: AbortSignal): Promise<string> => {
  const canonical = normalizeTelegramPublicUsername(username);
  if (canonical === null) throw runtimeError('INVALID_PUBLIC_USERNAME', 'Enter a public Telegram channel username.');
  const chat = await client.getChat('@' + canonical, signal);
  if (chat.type !== 'channel' || !Number.isSafeInteger(chat.id) || chat.id >= 0 ||
      chat.username?.toLowerCase() !== canonical) {
    throw runtimeError('TELEGRAM_PUBLIC_IDENTITY_UNVERIFIED', 'Public channel username and numeric peer could not be verified.');
  }
  return String(chat.id);
};

export interface TelegramRuntimeDeps {
  readonly loadConfig: () => Promise<TelegramConfigPersisted>;
  readonly hasToken: () => Promise<boolean>;
  readonly hasHostPermission?: (origin: string) => Promise<boolean>;
  readonly client: TelegramBotClient;
  readonly adapter: TelegramSourceAdapter;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly ingestor?: BoundedSocialEventIngestor;
  readonly settings: SettingsRepository;
  readonly publicFetch?: typeof fetch;
  readonly now: () => number;
  readonly runRecorder?: SocialCollectionRunRecorder;
}

const emptyRun = (): TelegramRunResultData => ({
  receivedCount:0, acceptedCount:0, rejectedCount:0, quarantinedCount:0, fetchedUpdates:0, skippedUpdates:0,
  insertedCount:0, updatedCount:0, unchangedCount:0, failedCount:0, checkpointCommitted:false,
});

type RunOutcome = { readonly result: TelegramRunResultData; readonly error: StructuredError | null };

export class TelegramRuntime {
  private inFlight: Promise<RunOutcome> | null = null;
  constructor(private readonly deps: TelegramRuntimeDeps) {}

  private async loadEligibleConfig(): Promise<TelegramConfigPersisted> {
    const config = await this.deps.loadConfig();
    const state = await this.deps.settings.getOrDefault(COLLECTION_DESIRED_STATE_KEY, desiredCollectionStateSchema, 'running');
    if (state !== 'running') throw runtimeError('COLLECTION_DISABLED', 'Global collection is not running.');
    if (!config.enabled) throw runtimeError('SOURCE_DISABLED', 'Telegram source is disabled.');
    return config;
  }

  private eligible(config: TelegramConfigPersisted, method: SocialCollectionMethod): AuthorizedSocialTarget[] {
    return telegramAuthorizedTargets(config).filter((target) =>
      this.deps.targetRegistry.isAuthorizedForMethod('telegram',target.containerId,method) &&
      (method !== 'public-preview' || (target.containerType === 'channel' &&
        normalizeTelegramPublicUsername(config.publicChannelUsernames?.[target.containerId] ?? '') !== null)));
  }

  private async permission(origin: string): Promise<boolean> {
    return this.deps.hasHostPermission ? this.deps.hasHostPermission(origin) : true;
  }

  async nextRunAt(): Promise<number | null> {
    try {
      const config = await this.loadEligibleConfig();
      if (!await this.deps.hasToken() || !await this.permission('https://api.telegram.org/*')) return null;
      if (this.eligible(config,'official-api').length === 0 &&
          (!this.deps.ingestor || this.eligible(config,'public-preview').length === 0 ||
            !await this.permission('https://t.me/*'))) return null;
      const next = await this.deps.settings.getOrDefault(TELEGRAM_NEXT_POLL_KEY,z.number().nonnegative(),this.deps.now());
      const cooldown = await this.deps.settings.getOrDefault(TELEGRAM_COOLDOWN_KEY,z.number().nonnegative(),0);
      return Math.max(next,cooldown);
    } catch {
      return null;
    }
  }

  run(trigger:CollectionTrigger = 'manual_run'): Promise<RunOutcome> {
    if (this.inFlight) return this.inFlight;
    const task = this.execute(trigger).finally(() => { this.inFlight = null; });
    this.inFlight = task;
    return task;
  }

  private async execute(trigger:CollectionTrigger): Promise<RunOutcome> {
    const config = await this.loadEligibleConfig();
    const bots = this.eligible(config,'official-api');
    const previews = this.eligible(config,'public-preview');
    if (bots.length === 0 && previews.length === 0) throw runtimeError('SCOPE_NOT_ALLOWED','No approved Telegram polling target is enabled.');
    if (!await this.deps.hasToken()) throw runtimeError('TELEGRAM_NOT_CONFIGURED','Bot Token is required for Bot API and verified public channel identity.');
    if (!await this.permission('https://api.telegram.org/*')) throw runtimeError('BROWSER_PERMISSION_REQUIRED','Telegram API host permission is required.');
    const started = this.deps.now();
    let cooldown = await this.deps.settings.getOrDefault(TELEGRAM_COOLDOWN_KEY,z.number().nonnegative(),0);
    if (cooldown > started) throw createStructuredError({code:'TELEGRAM_RATE_LIMITED',category:'RATE_LIMITED',message:'Telegram collection is waiting for its retry window.',sourceId:'telegram',retryable:true,context:{retryAfterMs:cooldown-started}});
    await this.deps.settings.set(TELEGRAM_NEXT_POLL_KEY,started + DEFAULT_COLLECTION_CONFIG.defaultPollingIntervalMs);
    let result = emptyRun();
    let duplicateCount = 0;
    let error: StructuredError | null = null;
    let successful = false;
    const signal = AbortSignal.timeout(DEFAULT_COLLECTION_CONFIG.maxJobDurationMs);
    const rememberError = (failure: unknown): void => {
      const parsed = structuredErrorSchema.safeParse(failure);
      error = parsed.success ? parsed.data : createStructuredError({
        code:'TELEGRAM_COLLECTION_FAILED',category:'SOURCE_UNAVAILABLE',message:'Telegram collection failed.',sourceId:'telegram',retryable:true,
      });
      if (parsed.success && parsed.data.category === 'RATE_LIMITED') {
        const retryAfter = parsed.data.context?.['retryAfterMs'];
        cooldown = Math.max(cooldown,this.deps.now()+ (typeof retryAfter === 'number' && Number.isFinite(retryAfter) ? Math.max(60_000,retryAfter) : 60_000));
      }
      result = {...result,failedCount:result.failedCount+1};
    };
    if (bots.length > 0) {
      try {
        const latest = await this.loadEligibleConfig();
        if (this.eligible(latest,'official-api').length > 0 && await this.deps.hasToken() && await this.permission('https://api.telegram.org/*')) {
          const poll = await this.deps.adapter.pollUpdates(signal);
          const i = poll.ingestion;
          duplicateCount += i.duplicateCount;
          result = {receivedCount:poll.fetchedUpdates,acceptedCount:i.acceptedCount,rejectedCount:i.rejectedCount+poll.skippedUpdates,
            quarantinedCount:i.quarantinedCount,fetchedUpdates:poll.fetchedUpdates,skippedUpdates:poll.skippedUpdates,
            insertedCount:i.insertedCount,updatedCount:i.updatedCount,unchangedCount:i.unchangedCount,failedCount:i.failedCount,
            checkpointCommitted:poll.checkpointCommitted};
          error = i.errors[0] ?? null;
          successful = i.failedCount === 0 && i.errors.length === 0;
        }
      } catch (failure) { rememberError(failure); }
    }
    for (const target of previews) {
      if (signal.aborted || cooldown > this.deps.now()) break;
      try {
        const latest = await this.loadEligibleConfig();
        const username = latest.publicChannelUsernames?.[target.containerId];
        if (!username || !this.eligible(latest,'public-preview').some((item)=> item.containerId===target.containerId)) continue;
        if (!this.deps.ingestor || !await this.permission('https://t.me/*') || !await this.permission('https://api.telegram.org/*') || !await this.deps.hasToken()) {
          throw runtimeError('BROWSER_PERMISSION_REQUIRED','Public Preview requires host permission and current identity verification.');
        }
        if (await verifyTelegramPublicPeer(this.deps.client,username,signal) !== target.containerId)
          throw runtimeError('TELEGRAM_PUBLIC_IDENTITY_UNVERIFIED','The public username now belongs to a different peer.');
        const beforeFetch = await this.loadEligibleConfig();
        if (beforeFetch.publicChannelUsernames?.[target.containerId] !== username ||
          !this.eligible(beforeFetch,'public-preview').some((item)=>item.containerId===target.containerId)) continue;
        const adapter = new TelegramPublicSourceAdapter({channels:[username], ...(this.deps.publicFetch ? {fetchImpl:this.deps.publicFetch}:{}), now:()=>new Date(this.deps.now()).toISOString()});
        const page = await adapter.collect({scopeId:username,checkpoint:null,cursor:null,limit:20,mode:'incremental',signal});
        const beforeVerify = await this.loadEligibleConfig();
        if (beforeVerify.publicChannelUsernames?.[target.containerId] !== username ||
          !this.eligible(beforeVerify,'public-preview').some((item)=>item.containerId===target.containerId)) continue;
        if (await verifyTelegramPublicPeer(this.deps.client,username,signal) !== target.containerId)
          throw runtimeError('TELEGRAM_PUBLIC_IDENTITY_UNVERIFIED','The public username changed during collection.');
        const records = page.rawRecords.map((raw)=>adapter.toVerifiedSocialRecord(raw,target.containerId)).filter((record):record is SocialRecord=>record!==null);
        const beforeCommit = await this.loadEligibleConfig();
        if (beforeCommit.publicChannelUsernames?.[target.containerId] !== username ||
          !this.eligible(beforeCommit,'public-preview').some((item)=>item.containerId===target.containerId)) continue;
        const i = await this.deps.ingestor.ingest(records,'telegram','public-preview',new Date(this.deps.now()).toISOString(),target.containerId,false);
        duplicateCount += i.duplicateCount;
        result = {...result,receivedCount:result.receivedCount+page.rawRecords.length,acceptedCount:result.acceptedCount+i.acceptedCount,
          rejectedCount:result.rejectedCount+i.rejectedCount+page.rawRecords.length-records.length,quarantinedCount:result.quarantinedCount+i.quarantinedCount,
          insertedCount:result.insertedCount+i.insertedCount,updatedCount:result.updatedCount+i.updatedCount,unchangedCount:result.unchangedCount+i.unchangedCount,
          failedCount:result.failedCount+i.failedCount};
        error = i.errors[0] ?? error;
        successful ||= i.failedCount === 0 && i.errors.length === 0;
      } catch (failure) { rememberError(failure); }
    }
    if (cooldown > started) await this.deps.settings.set(TELEGRAM_COOLDOWN_KEY,cooldown);
    if (successful) await this.deps.settings.set(TELEGRAM_LAST_SUCCESS_KEY,new Date(this.deps.now()).toISOString());
    await this.deps.runRecorder?.record({sourceId:'telegram',scopeId:'telegram-poll',trigger,startedAt:new Date(started).toISOString(),counts:{...result,duplicateCount},error});
    return {result,error};
  }
}
