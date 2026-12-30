import {
  evaluateZaloProductionReadiness,
  type ZaloReadinessInput,
} from './zalo-identity-verification';

export type ZaloRuntimeState =
  | 'disabled'
  | 'diagnostic'
  | 'blocked'
  | 'waiting_for_permission'
  | 'waiting_for_authorized_group'
  | 'ready'
  | 'collecting'
  | 'recovering'
  | 'error';

export interface ZaloActivationResult {
  readonly activated: boolean;
  readonly state: ZaloRuntimeState;
  readonly generation: number;
  readonly activeGroupId: string | null;
  readonly blockedReasons: readonly string[];
}

export class ZaloProductionController {
  private state: ZaloRuntimeState = 'diagnostic';
  private generation = 0;
  private activeGroupId: string | null = null;
  private blockedReasons: readonly string[] = [];

  getState(): ZaloActivationResult {
    return {
      activated: this.state === 'collecting',
      state: this.state,
      generation: this.generation,
      activeGroupId: this.activeGroupId,
      blockedReasons: this.blockedReasons,
    };
  }

  activate(input: {
    readonly enabled: boolean;
    readonly groupId: string | null;
    readonly readiness: ZaloReadinessInput;
  }): ZaloActivationResult {
    if (!input.enabled) {
      this.deactivate();
      return this.getState();
    }

    const readiness = evaluateZaloProductionReadiness(input.readiness);
    if (readiness.state !== 'READY_FOR_ACTIVATION') {
      this.state = 'blocked';
      this.activeGroupId = null;
      this.blockedReasons = readiness.blockedReasons;
      return this.getState();
    }

    if (!input.groupId || input.groupId.trim().length === 0) {
      this.state = 'waiting_for_authorized_group';
      this.activeGroupId = null;
      this.blockedReasons = ['Active authorized group ID is required.'];
      return this.getState();
    }

    const normalizedGroupId = input.groupId.trim();
    if (
      this.state === 'collecting' &&
      this.activeGroupId === normalizedGroupId
    ) {
      return this.getState();
    }

    this.generation += 1;
    this.activeGroupId = normalizedGroupId;
    this.blockedReasons = [];
    this.state = 'collecting';
    return this.getState();
  }

  switchConversation(nextGroupId: string | null): ZaloActivationResult {
    if (this.state === 'disabled') return this.getState();
    this.generation += 1;
    const normalizedGroupId = nextGroupId?.trim() || null;
    if (
      this.state === 'collecting' &&
      normalizedGroupId !== null &&
      normalizedGroupId === this.activeGroupId
    ) {
      return this.getState();
    }
    this.activeGroupId = null;
    this.state = 'waiting_for_authorized_group';
    this.blockedReasons = ['New conversation requires its own identity verification and authorization.'];
    return this.getState();
  }

  isEventGenerationCurrent(
    eventGeneration: number,
    eventGroupId: string,
  ): boolean {
    return (
      this.state === 'collecting' &&
      eventGeneration === this.generation &&
      this.activeGroupId === eventGroupId.trim()
    );
  }

  deactivate(): ZaloActivationResult {
    if (this.state === 'disabled') {
      return this.getState();
    }
    this.generation += 1;
    this.activeGroupId = null;
    this.blockedReasons = [];
    this.state = 'disabled';
    return this.getState();
  }
}
