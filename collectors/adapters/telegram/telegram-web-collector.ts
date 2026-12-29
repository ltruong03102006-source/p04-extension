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
    recordTypes: ['post', 'message'],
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
