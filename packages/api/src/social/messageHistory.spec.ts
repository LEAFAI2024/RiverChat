import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import {
  createAgentMessageHistoryHost,
  registerAgentMessageHistory,
  getAgentMessageHistorySavedContent,
  applyAgentMessageHistorySavedContent,
  finalizeAgentMessageHistoryAfterDrain,
} from './messageHistory';

const binding = {
  ownerUserId: 'owner',
  conversationId: 'a1111111-1111-4111-8111-111111111111',
  responseMessageId: 'response',
  parentMessageId: 'user-turn',
  senderAgentId: 'agent_staff',
  sender: 'Staff Agent',
};
const payload = {
  toolCallId: 'call',
  clientMsgID: 'client',
  senderAgentId: 'agent_staff',
  recipientAgentId: 'agent_master',
  recipient: 'Master Agent',
  message: 'Synthetic result',
};

function setup() {
  const prepare = jest.fn().mockResolvedValue({ status: 'prepared' });
  const settle = jest.fn().mockResolvedValue({ status: 'settled' });
  const ensureResponse = jest.fn().mockResolvedValue(undefined);
  const assertAllowed = jest.fn().mockResolvedValue(undefined);
  const finalize = jest.fn().mockResolvedValue({ status: 'finalized' });
  const host = createAgentMessageHistoryHost({
    store: {
      prepareAgentMessageHistory: prepare,
      settleAgentMessageHistory: settle,
      finalizeAgentMessageHistory: finalize,
    },
    ensureResponse,
    assertAllowed,
  });
  return { host, prepare, settle, ensureResponse, assertAllowed, finalize };
}

it('requires trusted binding and durable skeleton/reference before preparing canonical content', async () => {
  const s = setup();
  await expect(s.host.prepare(payload)).rejects.toThrow('BINDING_UNAVAILABLE');
  expect(s.ensureResponse).not.toHaveBeenCalled();
  s.host.bind(binding);
  await Promise.all([s.host.prepare(payload), s.host.prepare({ ...payload, toolCallId: 'other' })]);
  expect(s.ensureResponse).toHaveBeenCalledTimes(1);
  expect(s.ensureResponse.mock.invocationCallOrder[0]).toBeLessThan(
    s.prepare.mock.invocationCallOrder[0],
  );
  expect(s.host.saveOptions('response')).toEqual({ requireExistingMessage: true });
  expect(s.host.saveOptions('another-response')).toEqual({});
  expect(s.prepare).toHaveBeenCalledWith(expect.objectContaining({ ...binding, ...payload }));
});

it('does not prepare or permit terminal upsert when skeleton persistence fails', async () => {
  const s = setup();
  s.host.bind(binding);
  s.ensureResponse.mockRejectedValue(new Error('storage unavailable'));
  await expect(s.host.prepare(payload)).rejects.toThrow('storage unavailable');
  expect(s.prepare).not.toHaveBeenCalled();
  expect(s.host.saveOptions('response')).toEqual({ requireExistingMessage: true });
});

it('rechecks lifecycle before DB preparation and each transport or settlement boundary', async () => {
  const s = setup();
  s.host.bind(binding);
  const prepared = await s.host.prepare(payload);
  if (prepared.status !== 'prepared') throw new Error('Expected new preparation');
  s.assertAllowed.mockRejectedValue(new Error('generation retired'));
  await expect(prepared.assertCanSend()).rejects.toThrow('generation retired');
  await expect(prepared.settle('{"status":"accepted"}')).rejects.toThrow('generation retired');
  expect(s.settle).not.toHaveBeenCalled();
});

it('rejects conflicting onStart identity instead of moving an already prepared response', () => {
  const s = setup();
  s.host.bind(binding);
  expect(() => s.host.bind({ ...binding, responseMessageId: 'replacement' })).toThrow(
    'BINDING_CONFLICT',
  );
});

it('finalizes only an actually prepared response after its owning provider drain', async () => {
  const s = setup();
  s.host.bind(binding);
  await s.host.finalizeAfterDrain();
  expect(s.finalize).not.toHaveBeenCalled();
  await s.host.prepare(payload);
  await s.host.finalizeAfterDrain();
  expect(s.finalize).toHaveBeenCalledWith(binding);
  s.finalize.mockResolvedValue({ status: 'unavailable' });
  await expect(s.host.finalizeAfterDrain()).rejects.toThrow('HISTORY_UNAVAILABLE');
});

it('uses the merged durable content for FINAL without replacing unrelated responses', async () => {
  const s = setup();
  const req = {};
  registerAgentMessageHistory(req, s.host);
  s.host.bind(binding);
  const content: NonNullable<TMessage['content']> = [
    { type: ContentTypes.TEXT, text: 'Synthetic durable content' },
  ];
  expect(getAgentMessageHistorySavedContent(req, 'response', content)).toEqual({});
  await s.host.prepare(payload);
  expect(getAgentMessageHistorySavedContent(req, 'response', content)).toEqual({ content });
  expect(getAgentMessageHistorySavedContent(req, 'other', content)).toEqual({});
  const response = { messageId: 'response', content: [] };
  applyAgentMessageHistorySavedContent(req, response, content);
  expect(response.content).toEqual(content);
});

it('reports a safe drain-finalization failure without blocking other request cleanup', async () => {
  const s = setup();
  const req = {};
  const log = jest.fn();
  registerAgentMessageHistory(req, s.host);
  s.host.bind(binding);
  await s.host.prepare(payload);
  s.finalize.mockRejectedValue(new Error('Synthetic private body must not be logged'));
  await expect(finalizeAgentMessageHistoryAfterDrain(req, log)).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(log.mock.calls)).not.toContain('Synthetic private body');
});
