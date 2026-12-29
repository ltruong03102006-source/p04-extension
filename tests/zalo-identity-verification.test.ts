import { describe, expect, it } from 'vitest';
import {
  compareZaloGroupIdentity,
  compareZaloMessageIdentities,
  createZaloVerificationSnapshot,
  evaluateZaloProductionReadiness,
} from '@/collectors/adapters/zalo';

const NOW = '2026-12-29T10:00:00.000Z';

describe('Zalo identity verification', () => {
  it('creates bounded privacy-safe snapshot with duplicate counting', () => {
    const snapshot = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m1', 'm2', 'm1', '  '],
      missingIdCount: 1,
      capturedAt: NOW,
      scenario: 'baseline',
    });
    expect(snapshot.uniqueMessageCount).toBe(2);
    expect(snapshot.duplicateMessageCount).toBe(1);
    expect(snapshot.missingIdCount).toBe(1);
    expect(snapshot.status).toBe('RUNNING');
  });

  it('compares stable, changed, and missing group identities', () => {
    const baseline = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m1'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'baseline',
    });
    const same = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m1'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'reload',
    });
    const changed = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-b',
      messageFingerprints: ['m1'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'reload',
    });
    const missing = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: null,
      messageFingerprints: ['m1'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'reload',
    });

    expect(compareZaloGroupIdentity(baseline, same).status).toBe('PASSED');
    expect(compareZaloGroupIdentity(baseline, changed).status).toBe('FAILED');
    expect(compareZaloGroupIdentity(baseline, missing).status).toBe(
      'INCONCLUSIVE',
    );
  });

  it('compares overlapping and non-overlapping message identities', () => {
    const baseline = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m1', 'm2', 'm3'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'baseline',
    });
    const partialOverlap = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m3', 'm4'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'reload',
    });
    const noOverlap = createZaloVerificationSnapshot({
      sessionId: 'sess-1',
      conversationFingerprint: 'fp-group-a',
      messageFingerprints: ['m8', 'm9'],
      missingIdCount: 0,
      capturedAt: NOW,
      scenario: 'reload',
    });

    const overlapRes = compareZaloMessageIdentities(baseline, partialOverlap);
    expect(overlapRes.status).toBe('PASSED');
    expect(overlapRes.overlapCount).toBe(1);
    expect(compareZaloMessageIdentities(baseline, noOverlap).status).toBe(
      'INCONCLUSIVE',
    );
  });

  it('enforces production readiness gate and treats timestamp as optional', () => {
    const blocked = evaluateZaloProductionReadiness({
      groupIdentityStatus: 'PASSED',
      messageIdentityStatus: 'PASSED',
      conversationTypeStatus: 'INCONCLUSIVE',
      conversationType: 'unknown',
      conversationSwitchingStatus: 'NOT_RUN',
      timestampStatus: 'NOT_RUN',
      hasAuthorizedGroupConfig: false,
      hasRequiredPermissions: false,
    });
    expect(blocked.state).toBe('BLOCKED');
    expect(blocked.blockedReasons.length).toBeGreaterThanOrEqual(4);

    const ready = evaluateZaloProductionReadiness({
      groupIdentityStatus: 'PASSED',
      messageIdentityStatus: 'PASSED',
      conversationTypeStatus: 'PASSED',
      conversationType: 'group',
      conversationSwitchingStatus: 'PASSED',
      timestampStatus: 'NOT_RUN',
      hasAuthorizedGroupConfig: true,
      hasRequiredPermissions: true,
    });
    expect(ready.state).toBe('READY_FOR_ACTIVATION');
    expect(ready.blockedReasons).toEqual([]);
  });
});
