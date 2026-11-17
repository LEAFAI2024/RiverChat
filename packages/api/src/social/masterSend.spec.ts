import { createMasterConversationSender } from './masterSend';

const selection = {
  tenantId: 'tenant',
  userId: 'user',
  conversationId: 'master',
  responseMessageId: 'reply',
  recipientAgentId: 'staff',
};
const evidence = {
  ...selection,
  senderAgentId: 'master-agent',
  recipientConversationId: 'staff-chat',
  parentMessageId: 'question',
  generationStatus: 'complete' as const,
  persistenceComplete: true as const,
  body: 'Saved response',
};

function setup() {
  const loadAuthorizedEvidence = jest.fn().mockResolvedValue(evidence);
  const send = jest.fn().mockResolvedValue({ status: 'accepted', messageId: 'hub-1' });
  const begin = jest.fn().mockResolvedValue({ status: 'started' });
  const markAccepted = jest.fn().mockResolvedValue('accepted');
  const markNotSent = jest.fn().mockResolvedValue('released');
  return {
    loadAuthorizedEvidence,
    send,
    begin,
    markAccepted,
    markNotSent,
    dispatch: createMasterConversationSender({
      loadAuthorizedEvidence,
      send,
      begin,
      markAccepted,
      markNotSent,
    }),
  };
}

it('sends the saved response with a stable identity and returns the Hub result', async () => {
  const d = setup();
  expect(await d.dispatch(selection)).toEqual({ status: 'accepted', messageId: 'hub-1' });
  expect(d.loadAuthorizedEvidence).toHaveBeenCalledTimes(2);
  expect(d.send).toHaveBeenCalledWith(
    'master-agent',
    expect.objectContaining({
      body: 'Saved response',
      kind: 'request',
      recipient: expect.objectContaining({ principalId: 'staff' }),
    }),
  );
  await d.dispatch(selection);
  expect(d.send.mock.calls[0][1].idempotencyKey).toBe(d.send.mock.calls[1][1].idempotencyKey);
});

it.each([
  { userId: 'other' },
  { tenantId: 'other' },
  { conversationId: 'other' },
  { recipientAgentId: 'other' },
  { responseMessageId: 'other' },
  { senderAgentId: '' },
  { recipientConversationId: '' },
  { parentMessageId: '' },
  { generationStatus: 'running' },
  { persistenceComplete: false },
  { body: '' },
])('refuses mismatched or incomplete evidence: %j', async (change) => {
  const d = setup();
  d.loadAuthorizedEvidence.mockResolvedValue({ ...evidence, ...change });
  await expect(d.dispatch(selection)).rejects.toThrow('SOCIAL_MASTER_EVIDENCE_INVALID');
  expect(d.send).not.toHaveBeenCalled();
});

it('refuses a changed authorization or response before sending', async () => {
  const d = setup();
  d.loadAuthorizedEvidence
    .mockResolvedValueOnce(evidence)
    .mockResolvedValueOnce({ ...evidence, body: 'changed' });
  await expect(d.dispatch(selection)).rejects.toThrow('SOCIAL_MASTER_EVIDENCE_CHANGED');
  expect(d.send).not.toHaveBeenCalled();
});

it('propagates an uncertain Hub result without retrying', async () => {
  const d = setup();
  d.send.mockResolvedValue({ status: 'unknown_delivery' });
  expect(await d.dispatch(selection)).toEqual({ status: 'unknown_delivery' });
  expect(d.send).toHaveBeenCalledTimes(1);
  d.begin.mockResolvedValue({ status: 'existing' });
  expect(await d.dispatch(selection)).toEqual({ status: 'unknown_delivery' });
  expect(d.send).toHaveBeenCalledTimes(1);
});

it('does not resend after an accepted delivery', async () => {
  const d = setup();
  await d.dispatch(selection);
  d.begin.mockResolvedValue({ status: 'accepted', messageId: 'hub-1' });
  expect(await d.dispatch(selection)).toEqual({ status: 'accepted', messageId: 'hub-1' });
  expect(d.send).toHaveBeenCalledTimes(1);
});

it('keeps the key and rejects a changed destination or body through the journal', async () => {
  const d = setup();
  await d.dispatch(selection);
  d.loadAuthorizedEvidence.mockResolvedValue({
    ...evidence,
    recipientConversationId: 'other-chat',
  });
  d.begin.mockResolvedValue({ status: 'conflict' });
  await expect(d.dispatch(selection)).rejects.toThrow('SOCIAL_MASTER_SEND_CONFLICT');
  expect(d.begin.mock.calls[0][0]).toBe(d.begin.mock.calls[1][0]);
  expect(d.begin.mock.calls[0][1]).not.toBe(d.begin.mock.calls[1][1]);
  expect(d.send).toHaveBeenCalledTimes(1);
});

it('requires an atomic journal claim before concurrent sends', async () => {
  const d = setup();
  d.begin
    .mockResolvedValueOnce({ status: 'started' })
    .mockResolvedValueOnce({ status: 'existing' });
  const results = await Promise.all([d.dispatch(selection), d.dispatch(selection)]);
  expect(results).toContainEqual({ status: 'unknown_delivery' });
  expect(d.send).toHaveBeenCalledTimes(1);
});

it('releases a claim after a failure before Hub transport and allows a safe retry', async () => {
  const d = setup();
  d.send.mockRejectedValueOnce(new Error('signing failed'));
  await expect(d.dispatch(selection)).rejects.toThrow('SOCIAL_MASTER_SEND_NOT_SENT');
  expect(d.markNotSent).toHaveBeenCalledWith(d.begin.mock.calls[0][0], d.begin.mock.calls[0][1]);
  expect(d.send).toHaveBeenCalledTimes(1);
});

it('keeps the claim ambiguous when the send failure cannot be recorded as not sent', async () => {
  const d = setup();
  d.send.mockRejectedValueOnce(new Error('signing failed'));
  d.markNotSent.mockResolvedValue('unknown');
  await expect(d.dispatch(selection)).resolves.toEqual({ status: 'unknown_delivery' });
});

it('rejects an oversized transport request before claiming a delivery', async () => {
  const d = setup();
  d.loadAuthorizedEvidence.mockResolvedValue({ ...evidence, body: 'x'.repeat(65536) });
  await expect(d.dispatch(selection)).rejects.toThrow('HUB_V2_BODY_TOO_LARGE');
  expect(d.begin).not.toHaveBeenCalled();
  expect(d.send).not.toHaveBeenCalled();
});
