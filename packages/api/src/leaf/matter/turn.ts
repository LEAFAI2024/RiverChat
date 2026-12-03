import type { IUser } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import type { MatterPending } from './capture';
import {
  MAX_MATTER_OBSERVATIONS_PER_TURN,
  parseMatterObservation,
  type MatterObservation,
} from './observation';
import { MatterAdmissionError, type createMatterHost } from './host';

type MatterHost = ReturnType<typeof createMatterHost>;
type MatterTurnStatus = 'pending' | 'complete' | 'unavailable';
type MatterTurnAdmission = {
  status(): MatterTurnStatus | undefined;
  captureId(): string | undefined;
  observe(value: unknown): void;
  start(finished: boolean, response: unknown): Promise<void>;
  recover(): void;
};

export async function admitMatterTurn(input: {
  req: Request & { user?: IUser };
  res: Response;
  conversationId: string;
  sourceMessageId: string;
  responseMessageId: string;
  isRegenerate: boolean;
  isContinued: boolean;
  editedContent: unknown;
  isCompaction: boolean;
  isAgentTrigger: boolean;
  isAgentContinuation?: boolean;
  report(code: string): void;
}): Promise<MatterTurnAdmission> {
  let status: MatterTurnStatus | undefined;
  let pending: MatterPending | undefined;
  let observations: MatterObservation[] = [];
  let admissionStarted = false;
  let deliveryPromise: Promise<void> | undefined;
  const host = input.res.locals.leafMatterCaptureHost as MatterHost | undefined;
  const configuredPolicy = input.res.locals.leafMatterCapturePolicy as
    | { minimumScore: number; segmentIdleTimeoutHours: number }
    | undefined;
  const savedMinimumScore = input.req.user?.personalization?.matterObservationMinimumScore;
  const savedScoreValid =
    savedMinimumScore === undefined ||
    (Number.isInteger(savedMinimumScore) && savedMinimumScore >= 1 && savedMinimumScore <= 5);
  const policy =
    configuredPolicy && savedScoreValid
      ? {
          ...configuredPolicy,
          minimumScore: savedMinimumScore ?? configuredPolicy.minimumScore,
        }
      : undefined;
  const target: unknown = input.req.body?.matterCaptureTarget;
  const eligible =
    !input.req.body?.isTemporary &&
    !input.isRegenerate &&
    !input.isContinued &&
    input.editedContent == null &&
    !input.isCompaction &&
    !input.isAgentTrigger &&
    !input.isAgentContinuation &&
    !input.req.body?.privateEmailIntent &&
    (target === 'personal' || target === 'project') &&
    input.res.locals.leafMatterCaptureSourceAllowed === true &&
    policy != null &&
    host != null;

  if (eligible) {
    const sink = (value: unknown) => {
      if (observations.length >= MAX_MATTER_OBSERVATIONS_PER_TURN) return;
      const observation = parseMatterObservation(value);
      if (
        observation &&
        !observations.some((existing) => JSON.stringify(existing) === JSON.stringify(observation))
      )
        observations = [...observations, observation];
    };
    input.res.locals.leafMatterObservationSink = sink;
  }
  if (configuredPolicy && !savedScoreValid) input.report('MATTER_CAPTURE_POLICY_INVALID');

  return {
    status: () => status,
    captureId: () => pending?.pendingId,
    observe: (value: unknown) => {
      const sink = input.res.locals.leafMatterObservationSink;
      if (typeof sink !== 'function') return;
      const values = Array.isArray(value) ? value : value == null ? [] : [value];
      for (const observation of values) sink(observation);
    },
    start: async (finished: boolean, response: unknown) => {
      if (
        !eligible ||
        !host ||
        !policy ||
        !finished ||
        observations.length === 0 ||
        admissionStarted
      )
        return;
      const eligibleObservations = observations.filter(
        (observation): observation is Extract<MatterObservation, { kind: 'intent' }> =>
          observation.kind === 'intent' && observation.metaScore >= policy.minimumScore,
      );
      if (eligibleObservations.length === 0) return;
      if (
        !response ||
        typeof response !== 'object' ||
        !('messageId' in response) ||
        response.messageId !== input.responseMessageId
      ) {
        input.report('MATTER_CAPTURE_SOURCE_MISMATCH');
        return;
      }
      admissionStarted = true;
      status = 'pending';
      try {
        pending = await host.admit(input.req, {
          conversationId: input.conversationId,
          sourceMessageId: input.sourceMessageId,
          responseMessageId: input.responseMessageId,
          target: target as 'personal' | 'project',
          policy,
          observations: eligibleObservations,
          expectedProject: input.req.body?.matterExpectedProject,
        });
      } catch (error) {
        status = 'unavailable';
        input.report(
          error instanceof MatterAdmissionError
            ? `MATTER_CAPTURE_ADMISSION_${error.failure}`
            : 'MATTER_CAPTURE_ADMISSION_UNAVAILABLE',
        );
        return;
      }
      deliveryPromise = host.finish(input.req, pending).then(
        () => {
          status = 'complete';
        },
        () => {
          status = 'pending';
          input.report('MATTER_CAPTURE_PENDING');
        },
      );
    },
    recover: () => {
      if (!eligible || !host) return;
      const recovery = deliveryPromise
        ? deliveryPromise.then(() =>
            host.recover(input.req, input.conversationId, pending?.pendingId),
          )
        : host.recover(input.req, input.conversationId, pending?.pendingId);
      void recovery.catch(() => input.report('MATTER_CAPTURE_RECOVERY_UNAVAILABLE'));
    },
  };
}
