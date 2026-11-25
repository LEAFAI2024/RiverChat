import {
  createAgentMessageFenceSigner,
  getAgentMessageFenceKeyFingerprint,
} from './messageFenceSigner';

it('binds the fingerprint to the owner, turn, recipient and body', () => {
  const input = {
    tenantId: 'tenant',
    ownerUserId: 'owner',
    conversationId: 'conversation',
    turnId: 'turn',
    senderAgentId: 'master',
    recipientAgentId: 'staff',
    body: 'Hello',
  };
  const sign = createAgentMessageFenceSigner('ab'.repeat(32));
  expect(sign(input)).toMatch(/^[a-f0-9]{64}$/);
  expect(sign(input)).toBe(sign({ ...input }));
  expect(sign({ ...input, body: 'Changed' })).not.toBe(sign(input));
  expect(sign({ ...input, turnId: 'new-turn' })).not.toBe(sign(input));
  expect(createAgentMessageFenceSigner('cd'.repeat(32))(input)).not.toBe(sign(input));
  expect(getAgentMessageFenceKeyFingerprint('ab'.repeat(32))).not.toBe(
    getAgentMessageFenceKeyFingerprint('cd'.repeat(32)),
  );
  expect(() => createAgentMessageFenceSigner('')).toThrow('AGENT_MESSAGE_SIGNING_UNAVAILABLE');
});
