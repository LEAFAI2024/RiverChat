import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { MemorySaver } from '@langchain/langgraph';
import { tool } from '@librechat/agents/langchain/tools';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { Run, Providers, FakeChatModel, HookRegistry } from '@librechat/agents';
import type { ToolApprovalDecisionMap } from '@librechat/agents';
import type { Agents } from 'librechat-data-provider';
import { bindLeafExecutionTools, resolveLeafExecutionTools } from '../leaf/work/execution-tools';
import { createToolExecuteHandler } from '../agents/handlers';
import { discoverLeafTools } from '../agents/leafDiscovery';

test.each([false, true])(
  'discovered request-owned tools review all three calls and execute only approved calls (rejectAll=%s)',
  async (rejectAll) => {
    const sent: string[] = [];
    const agentId = 'synthetic-agent';
    const name = 'leaf_synthetic_send';
    const calls = [1, 2, 3].map((n) => ({
      name,
      id: `synthetic-call-${n}`,
      type: 'tool_call' as const,
      args: { text: `synthetic-text-${n}` },
    }));
    const saver = new MemorySaver();
    const config = {
      configurable: { thread_id: randomUUID(), user_id: 'synthetic-user' },
      streamMode: 'values' as const,
      version: 'v2' as const,
    };
    const network = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('SYNTHETIC_SDK_TEST_NETWORK_FORBIDDEN');
    });
    const build = async () => {
      const response = {};
      const executor = tool(
        async ({ text }) => {
          sent.push(text);
          return { sent: text };
        },
        {
          name,
          description: 'Synthetic in-memory effect, no external send',
          schema: z.object({ text: z.string() }),
        },
      );
      bindLeafExecutionTools(response, agentId, [executor]);
      const discovery = discoverLeafTools([executor]);
      const hooks = new HookRegistry();
      hooks.register('PreToolUse', {
        hooks: [async () => ({ decision: 'ask', allowedDecisions: ['approve', 'reject', 'edit'] })],
      });
      const llmConfig = {
        provider: Providers.OPENAI,
        model: 'synthetic-no-network',
        apiKey: 'synthetic-no-network',
        streaming: true,
        streamUsage: false,
      };
      const run = await Run.create({
        runId: 'synthetic-discovery-batch',
        graphConfig: {
          type: 'standard',
          llmConfig,
          agents: [
            {
              agentId,
              provider: Providers.OPENAI,
              endpoint: Providers.OPENAI,
              clientOptions: llmConfig,
              instructions: 'Execute only the scripted synthetic tools.',
              tools: discovery.tools,
              toolDefinitions: discovery.definitions,
              toolRegistry: discovery.registry,
              discoveredTools: [name],
            },
          ],
          compileOptions: { checkpointer: saver },
        },
        customHandlers: {
          on_tool_execute: createToolExecuteHandler({
            loadTools: async (names, executingAgentId) => ({
              loadedTools: resolveLeafExecutionTools(response, 'leaf', executingAgentId, names),
            }),
          }),
        },
        returnContent: true,
        tokenCounter: (value) => String(value).length,
        indexTokenCountMap: {},
        humanInTheLoop: { enabled: true },
        hooks,
      });
      if (!run.Graph) throw new Error('SYNTHETIC_GRAPH_REQUIRED');
      run.Graph.overrideModel = new FakeChatModel({
        responses: ['Synthetic done'],
        toolCalls: calls,
      });
      return run;
    };
    const initial = await build();
    await initial.processStream(
      { messages: [new HumanMessage('Synthetic three effects')] },
      config,
    );
    const interrupt = initial.getInterrupt();
    expect(interrupt?.payload.type).toBe('tool_approval');
    const payload = interrupt!.payload as Agents.ToolApprovalInterruptPayload;
    expect(payload.action_requests.map((request) => request.tool_call_id)).toEqual(
      calls.map((call) => call.id),
    );
    expect(sent).toEqual([]);
    const decisions: ToolApprovalDecisionMap = Object.fromEntries(
      calls.map((call, index) => [
        call.id,
        { type: rejectAll || index === 2 ? ('reject' as const) : ('approve' as const) },
      ]),
    );
    const resumed = await build();
    await resumed.resume(decisions, config);
    expect(resumed.getInterrupt()).toBeUndefined();
    expect(sent).toEqual(rejectAll ? [] : calls.slice(0, 2).map((call) => call.args.text));
    expect(network).not.toHaveBeenCalled();
  },
  30000,
);
