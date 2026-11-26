import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';

const proposal = z
  .object({
    title: z.string().trim().min(1).max(255),
    intentSummary: z.string().trim().min(1).max(255),
  })
  .strict();
const input = z.object({ issues: z.array(proposal).max(100) }).strict();
type MatterSignalProposal = z.infer<typeof proposal>;
type MatterSignalIssue = MatterSignalProposal & { issueKey: string };
export const MATTER_SIGNAL_TOOL = 'leaf_report_matter_intents';
const recorded = 'MATTER_INTENT_SIGNAL_RECORDED';

/** This only records the agent's proposal in the turn; no Matter is written here. */
export function createMatterSignalTool(options: {
  onExecuted: (issues: MatterSignalProposal[], callId: string) => Promise<void>;
}): ReturnType<typeof tool> {
  return tool(
    async ({ issues }, config?: { toolCall?: { id?: string } }) => {
      const callId = config?.toolCall?.id;
      if (!callId || callId.length > 256) throw new Error('MATTER_SIGNAL_INVALID');
      await options.onExecuted(issues, callId);
      return recorded;
    },
    {
      name: MATTER_SIGNAL_TOOL,
      description:
        'Report distinct actionable matters and a concise inferred user intent for each. Do not include identities or authorization. Call once for every eligible turn; use an empty issues array when there is no new matter.',
      schema: input,
    },
  );
}

function materializeIssues(callId: string, issues: MatterSignalProposal[]): MatterSignalIssue[] {
  return issues.map((issue, index) => ({
    issueKey: createHash('sha256')
      .update(JSON.stringify([callId, index]))
      .digest('hex'),
    ...issue,
  }));
}
export function digestMatterIssues(issues: MatterSignalIssue[]): string {
  return createHash('sha256').update(JSON.stringify(issues)).digest('hex');
}
export function digestMatterSignal(callId: string, issues: MatterSignalProposal[]): string {
  return digestMatterIssues(materializeIssues(callId, issues));
}

/** Accept signals only from a successfully executed, persisted tool call. */
export function readMatterSignal(call: {
  id?: string;
  name?: string;
  args?: string;
  output?: string;
}): MatterSignalIssue[] {
  if (
    call.name !== MATTER_SIGNAL_TOOL ||
    call.output !== recorded ||
    !call.id ||
    call.id.length > 256
  )
    throw new Error('MATTER_SIGNAL_INVALID');
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.args ?? '');
  } catch {
    throw new Error('MATTER_SIGNAL_INVALID');
  }
  const result = input.safeParse(parsed);
  if (!result.success) throw new Error('MATTER_SIGNAL_INVALID');
  return materializeIssues(call.id, result.data.issues);
}
