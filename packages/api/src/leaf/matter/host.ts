import { z } from 'zod';
import type { MatterPendingMethods } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { AuthContext } from '../foundation/types';
import type { MatterObservation } from './observation';
import type { MatterClientCall } from './client';
import type { MatterPending } from './capture';
import { createMatterCaptureRuntime } from './capture';

const part = z
  .object({
    type: z.string().optional(),
    tool_call: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        args: z.string().optional(),
        output: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
const row = z
  .object({
    messageId: z.string(),
    conversationId: z.string(),
    createdAt: z.date(),
    user: z.string(),
    tenantId: z.string(),
    parentMessageId: z.string().nullable().optional(),
    text: z.string().optional(),
    privacyRevision: z.string().optional(),
    isCreatedByUser: z.boolean(),
    isUserSubmitted: z.boolean().optional(),
    isTemporary: z.boolean().optional(),
    unfinished: z.boolean().optional(),
    error: z.boolean().optional(),
    content: z.array(part).optional(),
  })
  .passthrough();

type MatterHost = {
  admit(
    req: Request,
    input: {
      conversationId: string;
      sourceMessageId: string;
      responseMessageId: string;
      target: 'personal' | 'project';
      policy: { minimumScore: number; segmentIdleTimeoutHours: number };
      observations?: Extract<MatterObservation, { kind: 'intent' }>[];
      observation?: Extract<MatterObservation, { kind: 'intent' }>;
      expectedProject?: unknown;
    },
  ): Promise<MatterPending>;
  finish(req: Request, pending: MatterPending): Promise<void>;
  recover(
    req: Request,
    conversationId: string,
    excludePendingId?: string,
  ): Promise<{ pending: boolean }>;
};

export type MatterAdmissionFailure =
  | 'SOURCE_AUTH_UNAVAILABLE'
  | 'PROJECT_CONTEXT_CHANGED'
  | 'PENDING_CONFLICT'
  | 'PENDING_STORE_UNAVAILABLE';

export class MatterAdmissionError extends Error {
  constructor(readonly failure: MatterAdmissionFailure) {
    super(`MATTER_ADMISSION_${failure}`);
    this.name = 'MatterAdmissionError';
  }
}

export function createMatterHost(deps: {
  sourceInstance: string;
  sourceAccess(
    req: Request,
    conversationId: string,
  ): Promise<{ owner: AuthContext; projectId: string }>;
  pending: MatterPendingMethods;
  call(input: MatterClientCall): Promise<{ status: number; body: unknown }>;
}): MatterHost {
  const authorize = async (req: Request, pending: MatterPending) => {
    const { owner, projectId } = await deps.sourceAccess(req, pending.conversationId);
    if (
      owner.tenantId !== pending.tenantId ||
      owner.riverUserId !== pending.actorId ||
      projectId !== pending.sourceProjectId ||
      pending.sourceInstance !== deps.sourceInstance
    )
      throw new Error('MATTER_SOURCE_ACCESS_DENIED');
    return {
      owner,
      scope:
        pending.target === 'personal'
          ? { type: 'personal' as const, id: owner.riverUserId }
          : { type: 'community' as const, id: projectId, sourceInstance: deps.sourceInstance },
    };
  };
  const run = createMatterCaptureRuntime({
    authorize,
    readRows: async (pending) => {
      const rows = await deps.pending.getMatterCaptureMessages({
        tenantId: pending.tenantId,
        actorId: pending.actorId,
        conversationId: pending.conversationId,
        sourceMessageId: pending.sourceMessageId,
        responseMessageId: pending.responseMessageId,
      });
      if (!rows) throw new Error('MATTER_SOURCE_UNAVAILABLE');
      return { source: row.parse(rows.source), response: row.parse(rows.response) };
    },
    markReady: async (input) => {
      await deps.pending.markMatterPendingReady(input);
    },
    complete: async (input) => {
      await deps.pending.completeMatterPending(input);
    },
    call: deps.call,
  });
  return {
    async admit(
      req: Request,
      input: {
        conversationId: string;
        sourceMessageId: string;
        responseMessageId: string;
        target: 'personal' | 'project';
        policy: { minimumScore: number; segmentIdleTimeoutHours: number };
        observations?: Extract<MatterObservation, { kind: 'intent' }>[];
        observation?: Extract<MatterObservation, { kind: 'intent' }>;
        expectedProject?: unknown;
      },
    ) {
      let owner: AuthContext;
      let projectId: string;
      try {
        ({ owner, projectId } = await deps.sourceAccess(req, input.conversationId));
      } catch {
        throw new MatterAdmissionError('SOURCE_AUTH_UNAVAILABLE');
      }
      if (
        (input.target === 'project' && input.expectedProject !== projectId) ||
        (input.target === 'personal' && input.expectedProject !== undefined)
      )
        throw new MatterAdmissionError('PROJECT_CONTEXT_CHANGED');
      const { expectedProject: _expectedProject, ...pendingInput } = input;
      try {
        return await deps.pending.enqueueMatterPending({
          tenantId: owner.tenantId,
          actorId: owner.riverUserId,
          sourceInstance: deps.sourceInstance,
          sourceProjectId: projectId,
          ...pendingInput,
        });
      } catch (error) {
        throw new MatterAdmissionError(
          error instanceof Error && error.name === 'MatterPendingConflictError'
            ? 'PENDING_CONFLICT'
            : 'PENDING_STORE_UNAVAILABLE',
        );
      }
    },
    async finish(req: Request, pending: MatterPending) {
      // Existing pending records predate private observations. Keep them visible
      // as pending; they cannot be safely captured from legacy tool-call content.
      if (!(pending.observations?.length || pending.observation) || !pending.policy) return;
      await run(req, pending);
    },
    async recover(req: Request, conversationId: string, excludePendingId?: string) {
      const { owner } = await deps.sourceAccess(req, conversationId);
      let failed = false;
      for (const state of ['ready', 'awaiting'] as const) {
        const records = await deps.pending.listRecoverableMatterPending({
          tenantId: owner.tenantId,
          actorId: owner.riverUserId,
          state,
          limit: 20,
        });
        for (const record of records) {
          if (record.pendingId === excludePendingId) continue;
          if (!(record.observations?.length || record.observation) || !record.policy) continue;
          try {
            await run(req, record);
          } catch {
            failed = true;
            const identity = {
              tenantId: record.tenantId,
              actorId: record.actorId,
              pendingId: record.pendingId,
            };
            await deps.pending.deferMatterPending(identity);
          }
        }
      }
      return { pending: failed };
    },
  };
}
