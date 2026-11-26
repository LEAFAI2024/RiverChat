import { z } from 'zod';
import type { Request, Response } from 'express';
import type { MatterPending } from './capture';
import type { createMatterHost } from './host';
import { MATTER_SIGNAL_TOOL, readMatterSignal } from './signal';

type MatterHost = ReturnType<typeof createMatterHost>;
type MatterTurnStatus = 'pending' | 'complete' | 'unavailable' | 'signal_invalid';
type MatterTurnAdmission = {
  status(): MatterTurnStatus | undefined;
  captureId(): string | undefined;
  start(finished: boolean, response: unknown): void;
  recover(): void;
};
const savedResponse = z
  .object({
    content: z.array(
      z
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
        .passthrough(),
    ),
  })
  .passthrough();

function validSignal(response: unknown): boolean {
  const parsed = savedResponse.safeParse(response);
  if (!parsed.success) return false;
  const calls = parsed.data.content.filter(
    (item) => item.type === 'tool_call' && item.tool_call?.name === MATTER_SIGNAL_TOOL,
  );
  if (calls.length !== 1 || !calls[0].tool_call) return false;
  try {
    readMatterSignal(calls[0].tool_call);
    return true;
  } catch {
    return false;
  }
}

/** The turn records intent before generation; capture failures never alter the chat result. */
export async function admitMatterTurn(input: {
  req: Request;
  res: Response;
  conversationId: string;
  sourceMessageId: string;
  responseMessageId: string;
  isRegenerate: boolean;
  isContinued: boolean;
  editedContent: unknown;
  isCompaction: boolean;
  isAgentTrigger: boolean;
  report(code: string): void;
}): Promise<MatterTurnAdmission> {
  let status: MatterTurnStatus | undefined;
  let pending: MatterPending | undefined;
  const host = input.res.locals.leafMatterCaptureHost as MatterHost | undefined;
  const target: unknown = input.req.body?.matterCaptureTarget;
  const eligible =
    !input.req.body?.isTemporary &&
    !input.isRegenerate &&
    !input.isContinued &&
    input.editedContent == null &&
    !input.isCompaction &&
    !input.isAgentTrigger &&
    !input.req.body?.privateEmailIntent;
  if (eligible && (target === 'personal' || target === 'project')) {
    try {
      if (!host) throw new Error('MATTER_CAPTURE_UNAVAILABLE');
      const admitted = await host.admit(input.req, {
        conversationId: input.conversationId,
        sourceMessageId: input.sourceMessageId,
        responseMessageId: input.responseMessageId,
        target,
        expectedProject: input.req.body?.matterExpectedProject,
      });
      pending = admitted;
      input.res.locals.leafMatterSignalProof = (
        issues: Parameters<MatterHost['prove']>[2],
        callId: string,
      ) => host.prove(input.req, admitted, issues, callId);
      status = 'pending';
    } catch {
      status = 'unavailable';
      input.report('MATTER_CAPTURE_ADMISSION_UNAVAILABLE');
    }
  }
  return {
    status: () => status,
    captureId: () => pending?.pendingId,
    start: (finished: boolean, response: unknown) => {
      if (!pending || !host || !finished) return;
      if (!validSignal(response)) status = 'signal_invalid';
      void host.finish(input.req, pending).then(
        () => {
          status = 'complete';
        },
        (error: unknown) => {
          status =
            error instanceof Error && error.message === 'MATTER_SIGNAL_INVALID'
              ? 'signal_invalid'
              : 'pending';
          input.report('MATTER_CAPTURE_PENDING');
        },
      );
    },
    recover: () => {
      if (!host || !pending) return;
      void host.recover(input.req, input.conversationId, pending.pendingId).catch(() => {
        input.report('MATTER_CAPTURE_RECOVERY_UNAVAILABLE');
      });
    },
  };
}
