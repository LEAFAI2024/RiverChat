import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { FakeChatModel, Providers, Run } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { registerProvider } from '@librechat/agents/provider-registration';
import {
  __resetCheckpointerForTests,
  captureAgentEventCheckpoint,
  forkAgentEventCheckpoint,
  getAgentCheckpointer,
  LIBRECHAT_CHECKPOINT_NAMESPACE_KEY,
  LIBRECHAT_EVENT_ACTOR_INVOCATION_KEY,
} from './checkpointer';
import { setTurnTime, turnTimeContext } from './time';

it('uses the new turn time at the model after a real checkpoint fork', async () => {
  const inputs: string[] = [];
  class CaptureModel extends FakeChatModel {
    constructor(_config: object) {
      super({ responses: ['synthetic reply'] });
    }

    _streamResponseChunks(...args: Parameters<FakeChatModel['_streamResponseChunks']>) {
      inputs.push(JSON.stringify(args[0]));
      return super._streamResponseChunks(...args);
    }
  }
  const unregister = registerProvider({ provider: 'synthetic-time-provider', model: CaptureModel });
  const mongo = await MongoMemoryServer.create();
  try {
    await mongoose.connect(mongo.getUri());
    __resetCheckpointerForTests();
    const storage = { type: 'mongo' as const, ttl: 3600 };
    const saver = await getAgentCheckpointer(storage);
    expect(saver).toBeDefined();
    const config = (namespace: string, invocation: string, checkpointId?: string) => ({
      configurable: {
        thread_id: 'synthetic-time-test',
        checkpoint_ns: '',
        [LIBRECHAT_CHECKPOINT_NAMESPACE_KEY]: namespace,
        [LIBRECHAT_EVENT_ACTOR_INVOCATION_KEY]: invocation,
        ...(checkpointId == null ? {} : { checkpoint_id: checkpointId }),
      },
      streamMode: 'values' as const,
      version: 'v2' as const,
    });
    const runAt = async (
      at: number,
      namespace: string,
      invocation: string,
      checkpointId?: string,
    ) => {
      const agent = { additional_instructions: 'Stable guidance' };
      agent.additional_instructions = setTurnTime(agent, turnTimeContext(at, 'UTC'));
      const provider = 'synthetic-time-provider' as Providers;
      const llm = { provider, model: 'gpt-4o-mini', streaming: true };
      const run = await Run.create({
        runId: invocation,
        graphConfig: {
          type: 'standard',
          llmConfig: llm,
          agents: [{ agentId: 'agent', provider, clientOptions: llm, ...agent }],
          compileOptions: { checkpointer: saver },
        },
        returnContent: true,
        customHandlers: {},
        tokenCounter: (text) => String(text ?? '').length,
        indexTokenCountMap: {},
      });
      const before = inputs.length;
      await run.processStream(
        { messages: [new HumanMessage(`synthetic ${invocation}`)] },
        config(namespace, invocation, checkpointId),
      );
      expect(inputs).toHaveLength(before + 1);
      return inputs[before];
    };
    const first = await runAt(1_000, 'event-actor/base', 'first');
    const base = await captureAgentEventCheckpoint(
      'synthetic-time-test',
      'event-actor/base',
      'first',
      storage,
    );
    expect(base).not.toBeNull();
    const fork = await forkAgentEventCheckpoint(base!, 'event-actor/fork', 'second', storage);
    expect(fork).not.toBeNull();
    const second = await runAt(2_000, 'event-actor/fork', 'second', fork!.checkpointId);
    expect(first).toContain('1970-01-01T00:00:01.000Z');
    expect(second).toContain('1970-01-01T00:00:02.000Z');
    expect(second).not.toContain('1970-01-01T00:00:01.000Z');
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
    __resetCheckpointerForTests();
    unregister();
  }
}, 60000);
