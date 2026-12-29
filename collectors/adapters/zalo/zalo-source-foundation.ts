import type {
  AuthorizedSocialTarget,
  SocialRecord,
} from '@/core/contracts';
import {
  selectSocialCollectionMethod,
  type AuthorizedSocialTargetRegistry,
  type SocialDomCollector,
  type SocialSourceCapabilities,
} from '@/collectors/social';
import { ZALO_SOURCE_ID, isZaloWebUrl } from './zalo-parser';

export const ZALO_SOCIAL_CAPABILITIES: SocialSourceCapabilities = {
  source: ZALO_SOURCE_ID,
  methods: ['dom', 'official-api'],
  modes: ['event-driven', 'hybrid'],
  recordTypes: ['message'],
  requiresUserAuth: true,
  requiresBrowserTabForDom: true,
};

export interface ZaloDomGroupCollectorOptions {
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly readVisibleMessages: (
    target: AuthorizedSocialTarget,
  ) => Promise<readonly SocialRecord[]>;
}

export class ZaloDomGroupCollector implements SocialDomCollector {
  readonly capabilities: SocialSourceCapabilities = ZALO_SOCIAL_CAPABILITIES;

  constructor(private readonly options: ZaloDomGroupCollectorOptions) {}

  isSupportedUrl(url: string): boolean {
    return isZaloWebUrl(url);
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
        ZALO_SOURCE_ID,
        target.containerId,
        'dom',
      )
    ) {
      return [];
    }
    const items = await this.options.readVisibleMessages(target);
    return items.filter(
      (item) =>
        item.source === ZALO_SOURCE_ID &&
        item.type === 'message' &&
        item.collectionMethod === 'dom' &&
        item.containerId === target.containerId &&
        item.identityConfidence === 'high' &&
        item.externalId !== null,
    );
  }
}
