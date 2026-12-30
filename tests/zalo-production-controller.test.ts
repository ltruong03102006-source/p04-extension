import { describe, expect, it } from 'vitest';
import {
  ZaloProductionController,
  type ZaloReadinessInput,
} from '@/collectors/adapters/zalo';

const READY_INPUT: ZaloReadinessInput = {
  groupIdentityStatus: 'PASSED',
  messageIdentityStatus: 'PASSED',
  conversationTypeStatus: 'PASSED',
  conversationType: 'group',
  conversationSwitchingStatus: 'PASSED',
  timestampStatus: 'NOT_RUN',
  hasAuthorizedGroupConfig: true,
  hasRequiredPermissions: true,
};

describe('ZaloProductionController', () => {
  it('blocks activation when live identity verification has not passed', () => {
    const controller = new ZaloProductionController();
    const res = controller.activate({
      enabled: true,
      groupId: 'group-1',
      readiness: {
        ...READY_INPUT,
        groupIdentityStatus: 'NOT_RUN',
      },
    });
    expect(res.activated).toBe(false);
    expect(res.state).toBe('blocked');
    expect(res.blockedReasons.length).toBeGreaterThan(0);
  });

  it('activates idempotently when readiness passes and rejects duplicate bump', () => {
    const controller = new ZaloProductionController();
    const first = controller.activate({
      enabled: true,
      groupId: 'group-1',
      readiness: READY_INPUT,
    });
    const second = controller.activate({
      enabled: true,
      groupId: 'group-1',
      readiness: READY_INPUT,
    });
    expect(first.activated).toBe(true);
    expect(first.state).toBe('collecting');
    expect(second.generation).toBe(first.generation);
  });

  it('invalidates stale events on conversation switch and deactivates cleanly', () => {
    const controller = new ZaloProductionController();
    const started = controller.activate({
      enabled: true,
      groupId: 'group-a',
      readiness: READY_INPUT,
    });
    expect(
      controller.isEventGenerationCurrent(started.generation, 'group-a'),
    ).toBe(true);

    const switched = controller.switchConversation('group-b');
    expect(
      controller.isEventGenerationCurrent(started.generation, 'group-a'),
    ).toBe(false);
    expect(switched.activated).toBe(false);
    expect(switched.state).toBe('waiting_for_authorized_group');
    expect(
      controller.isEventGenerationCurrent(switched.generation, 'group-b'),
    ).toBe(false);
    const activated = controller.activate({ enabled: true, groupId: 'group-b', readiness: READY_INPUT });
    expect(controller.isEventGenerationCurrent(activated.generation, 'group-b')).toBe(true);

    const stopped = controller.deactivate();
    expect(stopped.state).toBe('disabled');
    expect(stopped.activated).toBe(false);
    const stoppedAgain = controller.deactivate();
    expect(stoppedAgain.generation).toBe(stopped.generation);
  });
});
