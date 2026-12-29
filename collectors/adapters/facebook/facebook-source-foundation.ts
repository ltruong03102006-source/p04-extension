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
import {
  FACEBOOK_SOURCE_ID,
  isFacebookUrl,
} from './facebook-post-parser';

export const FACEBOOK_SOCIAL_CAPABILITIES: SocialSourceCapabilities = {
  source: FACEBOOK_SOURCE_ID,
  methods: ['official-api', 'dom'],
  modes: ['polling', 'event-driven', 'hybrid'],
  recordTypes: ['post'],
  requiresUserAuth: true,
  requiresBrowserTabForDom: true,
};

export interface FacebookDomPostCollectorOptions {
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly readVisiblePosts: (
    target: AuthorizedSocialTarget,
  ) => Promise<readonly SocialRecord[]>;
}

export class FacebookDomPostCollector implements SocialDomCollector {
  readonly capabilities: SocialSourceCapabilities =
    FACEBOOK_SOCIAL_CAPABILITIES;

  constructor(private readonly options: FacebookDomPostCollectorOptions) {}

  isSupportedUrl(url: string): boolean {
    return isFacebookUrl(url);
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
        FACEBOOK_SOURCE_ID,
        target.containerId,
        'dom',
      )
    ) {
      return [];
    }
    const posts = await this.options.readVisiblePosts(target);
    return posts.filter(
      (post) =>
        post.source === FACEBOOK_SOURCE_ID &&
        post.type === 'post' &&
        post.collectionMethod === 'dom' &&
        post.containerId === target.containerId &&
        post.identityConfidence === 'high' &&
        post.externalId !== null,
    );
  }
}
