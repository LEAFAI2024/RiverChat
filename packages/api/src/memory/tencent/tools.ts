import { z } from 'zod';
import { toJsonSchema } from '@librechat/agents';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { FiltersConfig } from 'librechat-data-provider';
import type { LCTool } from '@librechat/agents';
import type { TencentMemoryRuntime } from './runtime';
import { extractMemoryContent } from '../../protection/adapters/submissions';
import { inspectContent } from '../../protection/runtime';

const executionBindings = new WeakMap<
  object,
  { agentId: string; tools: StructuredToolInterface[] }
>();

export function bindTencentMemoryTools(
  response: object,
  agentId: string,
  tools: StructuredToolInterface[],
): LCTool[] {
  executionBindings.set(response, { agentId, tools });
  return tools.map((tool) => {
    const converted = z
      .object({ definitions: z.record(z.record(z.unknown())) })
      .parse(toJsonSchema(tool.schema, tool.name));
    const parameters = z
      .object({ type: z.literal('object') })
      .passthrough()
      .parse(converted.definitions[tool.name]);
    return {
      name: tool.name,
      description: tool.description,
      parameters,
      allowed_callers: ['direct'],
    };
  });
}

export function resolveTencentMemoryTools(
  response: object,
  agentId: string | undefined,
  names: string[],
  executionContext?: { readonly depth: number },
): StructuredToolInterface[] {
  if (executionContext != null) return [];
  const binding = executionBindings.get(response);
  if (!binding || binding.agentId !== agentId) return [];
  return binding.tools.filter((tool) => names.includes(tool.name));
}

export const tencentMemoryInstructions: string =
  'Use the current conversation first. Call search_memory only when earlier private history is needed ' +
  'to answer the user or resume work. Do not search for greetings, acknowledgements, or facts already ' +
  'available in this conversation. Do not load Skills to recall personal history. Notebook is for ' +
  'explicit note/Notebook requests; it is only one source, not a replacement for memory. ' +
  'Historical search may be incomplete or unavailable; do not claim a missing result proves something ' +
  'was never said. Current user corrections and official work records take precedence. ' +
  'Completed conversations can be captured for background extraction; never claim extraction or ' +
  'long-term saving has completed merely because a capture was queued.';

/** One budget is shared by every memory call in this model turn, including parallel calls. */
export function createTencentMemoryTools({
  runtime,
  countTokens,
  tokenLimit,
  maxCalls,
  filters,
}: {
  runtime: TencentMemoryRuntime;
  countTokens: (text: string) => number;
  tokenLimit: number;
  maxCalls: number;
  filters?: FiltersConfig;
}): StructuredToolInterface[] {
  let remaining = tokenLimit;
  let calls = 0;
  let chain: Promise<string> = Promise.resolve('');

  return [
    tool(
      async ({ query, includeProfile }) => {
        const execute = async (): Promise<string> => {
          if (calls >= maxCalls || remaining <= 0) return 'MEMORY_TURN_BUDGET_REACHED';
          calls++;
          const reservation = await runtime.reserveBudget();
          if (!reservation.ok) return reservation.code;
          const allowance = Math.min(remaining, reservation.tokens);
          const result = await runtime.recall(query, countTokens, {
            includeProfile,
            tokenLimit: allowance,
          });
          if (result.status === 'unavailable')
            return `Historical memory is unavailable (${result.code}).`;
          if (result.status === 'disabled') return 'Historical memory is disabled for this user.';
          if (result.status === 'empty') return 'No matching valid historical memory was returned.';
          const finding = inspectContent(extractMemoryContent({ value: result.content }), {
            filters,
          });
          if (finding != null) return 'MEMORY_CONTENT_BLOCKED';
          const tokens = countTokens(result.content);
          if (!Number.isFinite(tokens) || tokens < 0 || tokens > allowance)
            return 'MEMORY_TURN_BUDGET_REACHED';
          remaining -= tokens;
          return result.content;
        };
        const pending = chain.then(execute, execute);
        chain = pending;
        return pending;
      },
      {
        name: 'search_memory',
        description:
          "Search the authenticated user's earlier private history only when the current conversation is insufficient. Returns a small, source-labelled excerpt under a shared per-turn budget. Do not use Skills or Notebook as a substitute. No write or notification is performed.",
        schema: z.object({
          query: z.string().trim().min(1).max(2048),
          includeProfile: z
            .boolean()
            .optional()
            .describe(
              'Request a compact long-term profile only when the question needs broader user background; otherwise omit.',
            ),
        }),
      },
    ),
  ];
}
