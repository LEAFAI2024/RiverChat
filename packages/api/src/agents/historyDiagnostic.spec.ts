import { AIMessage, HumanMessage, SystemMessage } from '@librechat/agents/langchain/messages';
import {
  setFreshProviderMessageProvenance,
  setInvalidProviderMessageProvenance,
} from '@librechat/agents';
import { createHistoryDiagnosticCallbacks } from './historyDiagnostic';

const conversationId = '8f9dda5d-ae4d-4e53-bb49-b753f285f9fd';
const options = {
  conversationId,
  runId: 'response-id',
  agentIds: ['operating'],
  onFailure: jest.fn(),
};

it('does nothing unless the exact conversation is explicitly selected', () => {
  const record = jest.fn();
  expect(createHistoryDiagnosticCallbacks({ ...options, record })).toEqual([]);
  expect(
    createHistoryDiagnosticCallbacks({ ...options, conversationIds: ['other'], record }),
  ).toEqual([]);
  expect(record).not.toHaveBeenCalled();
});

it('compares ordered run and final model identities without retaining message content', () => {
  const record = jest.fn();
  const messages = [
    new HumanMessage({ id: 'original', content: 'synthetic north gate' }),
    new AIMessage({ id: 'ack-1', content: 'received' }),
    new HumanMessage({ id: 'correction', content: 'synthetic west gate' }),
    new AIMessage({ id: 'ack-2', content: 'updated' }),
    new HumanMessage({ id: 'question', content: 'latest location?' }),
  ];
  const [callback] = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    messages,
    record,
  });
  callback.handleChatModelStart(
    undefined,
    [[new SystemMessage({ content: 'secret instructions' }), ...messages]],
    'model-call',
    'parent-call',
    { apiKey: 'secret key' },
    ['private tag'],
    { agentId: 'operating', langgraph_node: 'agent=operating', credentials: 'secret credentials' },
  );
  expect(
    record.mock.calls[0][0].batches[0].map((entry: { messageId: string }) => entry.messageId),
  ).toEqual(['original', 'ack-1', 'correction', 'ack-2', 'question']);
  expect(record.mock.calls[1][0]).toEqual({
    conversationId,
    runId: options.runId,
    rootAgentId: 'operating',
    phase: 'before_model',
    modelRunId: 'model-call',
    parentRunId: 'parent-call',
    agentId: 'operating',
    callKind: 'agent',
    batches: [
      [
        { messageId: null, role: 'system', lineage: { status: 'absent' } },
        { messageId: 'original', role: 'human', lineage: { status: 'absent' } },
        { messageId: 'ack-1', role: 'ai', lineage: { status: 'absent' } },
        { messageId: 'correction', role: 'human', lineage: { status: 'absent' } },
        { messageId: 'ack-2', role: 'ai', lineage: { status: 'absent' } },
        { messageId: 'question', role: 'human', lineage: { status: 'absent' } },
      ],
    ],
  });
  expect(JSON.stringify(record.mock.calls)).not.toMatch(
    /synthetic|secret|private tag|latest location/,
  );
});

it('keeps separate model calls and ignores arbitrary agent metadata', () => {
  const record = jest.fn();
  const [callback] = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    record,
  });
  callback.handleChatModelStart(undefined, [], 'summary-call', undefined, {}, [], {
    agentId: 'operating',
    summarization: true,
    stage: 'cache_hit_compaction',
  });
  callback.handleChatModelStart(undefined, [], 'root-call', undefined, {}, [], {
    agentId: 'operating',
  });
  expect(record.mock.calls[1][0]).toMatchObject({
    modelRunId: 'summary-call',
    agentId: 'operating',
    callKind: 'summary',
  });
  expect(record.mock.calls[2][0]).toMatchObject({
    modelRunId: 'root-call',
    agentId: 'operating',
    callKind: 'unknown',
  });
});

it('preserves valid and invalid source lineage without guessing missing message IDs', () => {
  const record = jest.fn();
  const derived = new HumanMessage('synthetic correction');
  setFreshProviderMessageProvenance(derived, [
    { attribution: 'user', sourceMessageId: 'source-correction' },
  ]);
  const invalid = new HumanMessage('synthetic malformed lineage');
  setInvalidProviderMessageProvenance(invalid);
  createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    messages: [derived, invalid],
    record,
  });
  expect(record.mock.calls[0][0].batches[0]).toEqual([
    {
      messageId: null,
      role: 'human',
      lineage: {
        status: 'valid',
        sourceMessageIds: ['source-correction'],
      },
    },
    { messageId: null, role: 'human', lineage: { status: 'invalid' } },
  ]);
});

it('never reads content, even when a content getter would throw', () => {
  const record = jest.fn();
  const message = new HumanMessage({ id: 'user-message', content: 'private content' });
  const content = jest.fn(() => {
    throw new Error('content must not be read');
  });
  Object.defineProperty(message, 'content', { get: content });
  const [callback] = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    messages: [message],
    record,
  });
  callback.handleChatModelStart(undefined, [[message]]);
  expect(content).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledTimes(2);
});

it('reports failed projection safely without preventing callback construction', () => {
  const onFailure = jest.fn();
  const record = jest.fn();
  const message = new HumanMessage('synthetic');
  jest.spyOn(message, 'getType').mockImplementation(() => {
    throw new Error('secret error');
  });
  const callbacks = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    messages: [message],
    record,
    onFailure,
  });
  expect(callbacks).toHaveLength(1);
  expect(record).not.toHaveBeenCalled();
  expect(onFailure).toHaveBeenCalledWith({
    conversationId,
    runId: options.runId,
    phase: 'before_run',
    modelRunId: null,
    code: 'AGENT_HISTORY_DIAGNOSTIC_FAILED',
  });
  expect(JSON.stringify(onFailure.mock.calls)).not.toContain('secret');
});

it('reports a failing sink for each phase without turning it into successful evidence', () => {
  const onFailure = jest.fn();
  const record = jest.fn(() => {
    throw new Error('secret sink failure');
  });
  const [callback] = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    record,
    onFailure,
  });
  expect(() => callback.handleChatModelStart(undefined, [], 'model-call')).not.toThrow();
  expect(onFailure.mock.calls.map(([failure]) => failure.phase)).toEqual([
    'before_run',
    'before_model',
  ]);
  expect(JSON.stringify(onFailure.mock.calls)).not.toContain('secret');
});

it('does not interrupt the conversation if both diagnostic sinks fail', () => {
  const record = jest.fn(() => {
    throw new Error('snapshot sink unavailable');
  });
  const onFailure = jest.fn(() => {
    throw new Error('failure sink unavailable');
  });
  const [callback] = createHistoryDiagnosticCallbacks({
    ...options,
    conversationIds: [conversationId],
    record,
    onFailure,
  });
  expect(() => callback.handleChatModelStart(undefined, [], 'model-call')).not.toThrow();
  expect(record).toHaveBeenCalledTimes(2);
  expect(onFailure).toHaveBeenCalledTimes(2);
});
