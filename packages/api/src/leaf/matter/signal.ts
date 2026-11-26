import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { createHash } from 'node:crypto';

const proposal = z
  .object({
    title: z.string().trim().min(1).max(255),
    intentSummary: z.string().trim().min(1).max(255),
  })
  .strict();
const input = z.object({ issues: z.array(proposal).min(1).max(100) }).strict();
export const MATTER_SIGNAL_TOOL = 'leaf_report_matter_intents';
const recorded = 'MATTER_INTENT_SIGNAL_RECORDED';

/** This only records the agent's proposal in the turn; no Matter is written here. */
export function createMatterSignalTool() {
  return tool(async () => recorded, {
    name: MATTER_SIGNAL_TOOL,
    description:
      'Report distinct actionable matters and a concise inferred user intent for each. Do not include identities or authorization. Call only when this turn contains a new matter.',
    schema: input,
  });
}

/** Accept signals only from a successfully executed, persisted tool call. */
export function readMatterSignal(call: {
  id?: string;
  name?: string;
  args?: string;
  output?: string;
}) {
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
  return result.data.issues.map((issue, index) => ({
    issueKey: createHash('sha256')
      .update(JSON.stringify([call.id, index]))
      .digest('hex'),
    ...issue,
  }));
}
