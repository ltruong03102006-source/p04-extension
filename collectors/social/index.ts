export { SocialCollectionRunRecorder, type SocialRunMetricsInput } from './social-run-recorder';
export {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
  selectSocialCollectionMethod,
  type BoundedSocialEventIngestorOptions,
  type SocialApiCollector,
  type SocialDomCollector,
  type SocialIngestionResult,
  type SocialMethodSelectionResult,
  type SocialSourceCapabilities,
} from './social-foundation';
export {
  SocialDataQualityGate,
  SOCIAL_QUALITY_POLICY_VERSION,
  type SocialQualityContext,
  type SocialQualityReason,
  type SocialQualityResult,
} from './social-quality-gate';
