import { z } from 'zod';
import { isoUtcTimestampSchema } from '@/core/validation';

export const zaloVerificationStatusSchema = z.enum([
  'NOT_RUN',
  'RUNNING',
  'PASSED',
  'FAILED',
  'INCONCLUSIVE',
  'BLOCKED',
]);

export type ZaloVerificationStatus = z.infer<
  typeof zaloVerificationStatusSchema
>;

export const zaloConversationTypeSchema = z.enum([
  'group',
  'private',
  'unknown',
]);

export type ZaloConversationType = z.infer<typeof zaloConversationTypeSchema>;

export const zaloVerificationScenarioSchema = z.enum([
  'baseline',
  'rerender',
  'conversation_switch',
  'reload',
  'reopen',
]);

export type ZaloVerificationScenario = z.infer<
  typeof zaloVerificationScenarioSchema
>;

export const zaloVerificationSnapshotSchema = z
  .object({
    sessionId: z.string().min(1),
    conversationFingerprint: z.string().min(1).nullable(),
    messageFingerprints: z.array(z.string().min(1)).max(100),
    uniqueMessageCount: z.number().int().nonnegative(),
    duplicateMessageCount: z.number().int().nonnegative(),
    missingIdCount: z.number().int().nonnegative(),
    capturedAt: isoUtcTimestampSchema,
    scenario: zaloVerificationScenarioSchema,
    status: zaloVerificationStatusSchema,
  })
  .strict();

export type ZaloVerificationSnapshot = z.infer<
  typeof zaloVerificationSnapshotSchema
>;

export interface ZaloIdentityComparisonResult {
  readonly status: ZaloVerificationStatus;
  readonly reason: string;
  readonly overlapCount: number;
}

export interface ZaloReadinessInput {
  readonly groupIdentityStatus: ZaloVerificationStatus;
  readonly messageIdentityStatus: ZaloVerificationStatus;
  readonly conversationTypeStatus: ZaloVerificationStatus;
  readonly conversationType: ZaloConversationType;
  readonly conversationSwitchingStatus: ZaloVerificationStatus;
  readonly timestampStatus: ZaloVerificationStatus;
  readonly hasAuthorizedGroupConfig: boolean;
  readonly hasRequiredPermissions: boolean;
}

export interface ZaloReadinessResult {
  readonly state: 'READY_FOR_ACTIVATION' | 'BLOCKED';
  readonly blockedReasons: readonly string[];
}

export const createZaloVerificationSnapshot = (input: {
  readonly sessionId: string;
  readonly conversationFingerprint: string | null;
  readonly messageFingerprints: readonly string[];
  readonly missingIdCount: number;
  readonly capturedAt: string;
  readonly scenario: ZaloVerificationScenario;
}): ZaloVerificationSnapshot => {
  const observed = input.messageFingerprints.slice(0, 100).map((id) => id.trim());
  const bounded = observed.filter((id) => id.length > 0);
  const uniqueSet = new Set(bounded);
  const duplicateMessageCount = bounded.length - uniqueSet.size;
  const hasConversation =
    input.conversationFingerprint !== null &&
    input.conversationFingerprint.trim().length > 0;

  return zaloVerificationSnapshotSchema.parse({
    sessionId: input.sessionId.trim(),
    conversationFingerprint: hasConversation
      ? input.conversationFingerprint.trim()
      : null,
    messageFingerprints: [...uniqueSet],
    uniqueMessageCount: uniqueSet.size,
    duplicateMessageCount,
    missingIdCount: Math.max(0, input.missingIdCount, observed.length - bounded.length),
    capturedAt: input.capturedAt,
    scenario: input.scenario,
    status: hasConversation ? 'RUNNING' : 'INCONCLUSIVE',
  });
};

export const compareZaloGroupIdentity = (
  baseline: ZaloVerificationSnapshot,
  current: ZaloVerificationSnapshot,
): ZaloIdentityComparisonResult => {
  if (!baseline.conversationFingerprint || !current.conversationFingerprint) {
    return {
      status: 'INCONCLUSIVE',
      reason: 'Missing conversation fingerprint in baseline or current snapshot.',
      overlapCount: 0,
    };
  }
  if (baseline.conversationFingerprint === current.conversationFingerprint) {
    return {
      status: 'PASSED',
      reason: 'Conversation fingerprint remained stable across snapshots.',
      overlapCount: 1,
    };
  }
  return {
    status: 'FAILED',
    reason: 'Conversation fingerprint changed for the compared snapshots.',
    overlapCount: 0,
  };
};

export const compareZaloMessageIdentities = (
  baseline: ZaloVerificationSnapshot,
  current: ZaloVerificationSnapshot,
): ZaloIdentityComparisonResult => {
  const conversation = compareZaloGroupIdentity(baseline, current);
  if (conversation.status !== 'PASSED') {
    return {
      status: conversation.status,
      reason: 'Message identities cannot be compared across unverified or different conversations.',
      overlapCount: 0,
    };
  }
  if (baseline.duplicateMessageCount > 0 || current.duplicateMessageCount > 0) {
    return {
      status: 'FAILED',
      reason: 'Duplicate message fingerprints prevent identity verification.',
      overlapCount: 0,
    };
  }
  if (
    baseline.missingIdCount > 0 ||
    current.missingIdCount > 0 ||
    baseline.messageFingerprints.length === 0 ||
    current.messageFingerprints.length === 0
  ) {
    return {
      status: 'INCONCLUSIVE',
      reason: 'Insufficient message fingerprints to compare.',
      overlapCount: 0,
    };
  }
  const baselineSet = new Set(baseline.messageFingerprints);
  let overlapCount = 0;
  for (const id of current.messageFingerprints) {
    if (baselineSet.has(id)) {
      overlapCount += 1;
    }
  }
  if (overlapCount === 0) {
    return {
      status: 'INCONCLUSIVE',
      reason: 'No overlapping message fingerprints (possible virtualization shift).',
      overlapCount: 0,
    };
  }
  return {
    status: 'PASSED',
    reason: `Matched ${overlapCount} overlapping message fingerprint(s).`,
    overlapCount,
  };
};

export const evaluateZaloProductionReadiness = (
  input: ZaloReadinessInput,
): ZaloReadinessResult => {
  const blockedReasons: string[] = [];

  if (input.groupIdentityStatus !== 'PASSED') {
    blockedReasons.push('Group identity verification is not PASSED.');
  }
  if (input.messageIdentityStatus !== 'PASSED') {
    blockedReasons.push('Message identity verification is not PASSED.');
  }
  if (
    input.conversationTypeStatus !== 'PASSED' ||
    input.conversationType !== 'group'
  ) {
    blockedReasons.push('Conversation type is not verified as group.');
  }
  if (input.conversationSwitchingStatus !== 'PASSED') {
    blockedReasons.push('Conversation switching verification is not PASSED.');
  }
  if (input.timestampStatus === 'FAILED' || input.timestampStatus === 'BLOCKED') {
    blockedReasons.push('Timestamp verification failed or is blocked.');
  }
  if (!input.hasAuthorizedGroupConfig) {
    blockedReasons.push('No authorized group target is configured.');
  }
  if (!input.hasRequiredPermissions) {
    blockedReasons.push('Required Zalo Web permissions are not granted.');
  }

  return {
    state: blockedReasons.length === 0 ? 'READY_FOR_ACTIVATION' : 'BLOCKED',
    blockedReasons,
  };
};
