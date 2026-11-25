const { z } = require('zod');
const { tool } = require('@langchain/core/tools');
const { HumanMessage } = require('@langchain/core/messages');
const { Run, Providers, FakeChatModel } = require('@librechat/agents');

it('feeds a work-tool result to the model before a separate message-tool call', async () => {
  const sent = [];
  const work = tool(async () => 'Synthetic result', {
    name: 'search_work',
    description: 'Search synthetic data',
    schema: z.object({}),
  });
  const send = tool(
    async (input) => {
      sent.push(input);
      return 'accepted';
    },
    {
      name: 'send_agent_message',
      description: 'Send a synthetic internal message',
      schema: z.object({ recipient: z.string(), message: z.string() }),
    },
  );
  const run = await Run.create({
    runId: 'social-tool-loop',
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
  const observed = [];
  let turn = 0;
  jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (messages) {
    observed.push(messages);
    const call =
      turn === 0
        ? { name: 'search_work', args: {}, id: 'work-call' }
        : turn === 1
          ? {
              name: 'send_agent_message',
              args: { recipient: 'Master', message: 'Synthetic result' },
              id: 'send-call',
            }
          : null;
    turn += 1;
    if (call) {
      yield model._createResponseChunk('', [
        {
          type: 'tool_call_chunk',
          index: 0,
          id: call.id,
          name: call.name,
          args: JSON.stringify(call.args),
        },
      ]);
    } else {
      yield model._createResponseChunk('Done');
    }
  });
  run.Graph.overrideModel = model;
  await run.processStream(
    { messages: [new HumanMessage('Find the information and tell Master.')] },
    {
      runName: 'AgentRun',
      configurable: { thread_id: 'social-tool-loop', user_id: 'synthetic-user' },
      streamMode: 'values',
      version: 'v2',
    },
  );
  expect(sent).toEqual([{ recipient: 'Master', message: 'Synthetic result' }]);
  expect(observed.length).toBeGreaterThanOrEqual(3);
  expect(
    observed[1].some(
      (message) => message._getType() === 'tool' && message.content === 'Synthetic result',
    ),
  ).toBe(true);
  expect(
    observed[2].some((message) => message._getType() === 'tool' && message.content === 'accepted'),
  ).toBe(true);
});
