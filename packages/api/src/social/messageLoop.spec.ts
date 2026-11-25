import { z } from 'zod';
import { tool } from '@langchain/core/tools';
import { HumanMessage } from '@langchain/core/messages';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import type { BaseMessage } from '@langchain/core/messages';
import { createOpenIMAgentChatSendPort } from './openIMAgentSend';
import { createAgentMessageTool } from './messageTool';

it('executes work then the actual message tool and returns the transport result to the model', async () => {
  const transport = jest.fn(async (message: { clientMsgID: string }) => ({
    serverMsgID: 'server',
    clientMsgID: message.clientMsgID,
  }));
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: 'agent_staff',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName: async () => [{ id: 'agent_master', name: 'Master', tenantId: 'tenant' }],
    authorizeAgentResource: async () => true,
    reserveMessage: async () => ({ release: async () => true }),
    send: transport,
  });
  const work = tool(async () => 'Synthetic result', {
    name: 'search_work',
    description: 'Search synthetic data',
    schema: z.object({}),
  });
  const send = createAgentMessageTool(port, 'agent_staff');
  const run = await Run.create({
    runId: 'agent-message-tool-loop',
    graphConfig: {
      type: 'standard',
      llmConfig: {
        provider: Providers.OPENAI,
        model: 'gpt-4o-mini',
        streaming: true,
        streamUsage: false,
      },
      instructions: 'Complete the task.',
      tools: [work, send],
    },
    returnContent: true,
    customHandlers: {},
    tokenCounter: (text) => String(text ?? '').length,
    indexTokenCountMap: {},
  });
  const model = new FakeChatModel({ responses: [''] });
  const observed: BaseMessage[][] = [];
  let turn = 0;
  jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (messages) {
    observed.push(messages);
    const calls = [
      { name: 'search_work', args: {}, id: 'work-call' },
      {
        name: 'send_agent_message',
        args: { recipient: 'Master', message: 'Synthetic result' },
        id: 'send-call',
      },
    ];
    const call = calls[turn];
    turn += 1;
    if (call)
      yield model._createResponseChunk('', [
        {
          type: 'tool_call_chunk',
          index: 0,
          id: call.id,
          name: call.name,
          args: JSON.stringify(call.args),
        },
      ]);
    else yield model._createResponseChunk('Done');
  });
  if (!run.Graph) throw new Error('Agent graph was not initialized');
  run.Graph.overrideModel = model;
  const runConfig = {
    runName: 'AgentRun',
    configurable: { thread_id: 'agent-message-tool-loop', user_id: 'synthetic-user' },
    streamMode: 'values' as const,
    version: 'v2' as const,
  };
  await run.processStream(
    { messages: [new HumanMessage('Find the information and tell Master.')] },
    runConfig,
  );
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ recipientAgentId: 'agent_master', text: 'Synthetic result' }),
  );
  expect(
    observed[1].some(
      (message) => message._getType() === 'tool' && message.content === 'Synthetic result',
    ),
  ).toBe(true);
  expect(
    observed[2].some(
      (message) =>
        message._getType() === 'tool' && message.content === JSON.stringify({ status: 'accepted' }),
    ),
  ).toBe(true);
});
