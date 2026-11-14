import { createAgentReply } from './agentReply';

const identity = {
  tenantId: 'tenant',
  userId: 'owner',
  deliveryKey: 'key',
  deliveryId: 'delivery',
  sourceId: 'source',
  messageId: 'original',
  agentId: 'agent',
};
const bound = {
  senderPrincipalId: 'sender',
  projectId: null,
  senderProjectScope: 'individual' as const,
  recipient: {
    tenantId: 'tenant',
    address: 'recipient-address',
    principalId: 'recipient',
    projectId: null,
    projectScope: 'individual' as const,
  },
};
const complete = {
  status: 'complete' as const,
  text: 'actual answer',
  responseMessageId: 'response',
  conversationId: 'conversation',
};

function setup() {
  const readResult = jest.fn(async () => complete);
  const authorize = jest.fn(async () => structuredClone(bound));
  const begin = jest.fn(async () => 'started' as 'started' | 'existing' | 'conflict');
  const markAccepted = jest.fn(async () => 'accepted' as 'accepted' | 'unknown' | 'conflict');
  const send = jest.fn(async () => ({ status: 'accepted' as const, messageId: 'hub-reply' }));
  return { readResult, authorize, begin, markAccepted, send };
}

it('sends only a completed result using the trusted original message and records the canonical reply', async () => {
  const deps = setup();
  expect(await createAgentReply(deps)(identity)).toBe('accepted');
  expect(deps.send).toHaveBeenCalledWith(
    'sender',
    expect.objectContaining({
      kind: 'reply',
      replyToMessageId: 'original',
      body: 'actual answer',
      recipient: bound.recipient,
    }),
  );
  expect(deps.markAccepted).toHaveBeenCalledWith(
    expect.objectContaining({ messageId: 'hub-reply' }),
  );
});

it('never sends on duplicate, conflict, missing authority, or authority change', async () => {
  const duplicate = setup();
  duplicate.begin.mockResolvedValue('existing');
  expect(await createAgentReply(duplicate)(identity)).toBe('unknown');
  expect(duplicate.send).not.toHaveBeenCalled();
  const conflict = setup();
  conflict.begin.mockResolvedValue('conflict');
  expect(await createAgentReply(conflict)(identity)).toBe('conflict');
  expect(conflict.send).not.toHaveBeenCalled();
  const changed = setup();
  changed.authorize
    .mockResolvedValueOnce(bound)
    .mockResolvedValueOnce({ ...bound, senderPrincipalId: 'other' });
  expect(await createAgentReply(changed)(identity)).toBe('unknown');
  expect(changed.send).not.toHaveBeenCalled();
});

it('never reports success for an ambiguous delivery or failed recording', async () => {
  const deps = setup();
  deps.markAccepted.mockResolvedValue('unknown');
  expect(await createAgentReply(deps)(identity)).toBe('unknown');
  const transport = setup();
  transport.send.mockRejectedValue(new Error('private provider detail'));
  expect(await createAgentReply(transport)(identity)).toBe('unknown');
  expect(transport.markAccepted).not.toHaveBeenCalled();
  const begin = setup();
  begin.begin.mockRejectedValue(new Error('write response lost'));
  expect(await createAgentReply(begin)(identity)).toBe('unknown');
  expect(begin.send).not.toHaveBeenCalled();
  const save = setup();
  save.markAccepted.mockRejectedValue(new Error('write response lost'));
  expect(await createAgentReply(save)(identity)).toBe('unknown');
  const invalid = setup();
  expect(await createAgentReply(invalid)({ ...identity, agentId: '' })).toBe('unknown');
  expect(invalid.readResult).not.toHaveBeenCalled();
});
