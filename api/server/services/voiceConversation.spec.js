const { getVoiceConversationIdentity, canUseBoundVoiceAgent } = require('./voiceConversation');

it('resolves the model from the saved conversation agent when no model was stored', async () => {
  const getConvo = jest.fn().mockResolvedValue({ endpoint: 'agents', agent_id: 'agent-a' });
  const getAgent = jest.fn().mockResolvedValue({ id: 'agent-a', model: 'configured-model' });
  await expect(getVoiceConversationIdentity(getConvo, getAgent, 'owner', 'chat')).resolves.toEqual({
    endpoint: 'agents',
    model: 'configured-model',
    agentId: 'agent-a',
  });
  expect(getConvo).toHaveBeenCalledWith('owner', 'chat');
  expect(getAgent).toHaveBeenCalledWith({ id: 'agent-a' });
});

it('does not use a different agent or invent a missing model', async () => {
  const getConvo = jest.fn().mockResolvedValue({ endpoint: 'agents', agent_id: 'agent-a' });
  const getAgent = jest.fn().mockResolvedValue({ id: 'agent-b', model: 'other-model' });
  await expect(getVoiceConversationIdentity(getConvo, getAgent, 'owner', 'chat')).resolves.toEqual({
    endpoint: 'agents',
    model: undefined,
    agentId: 'agent-a',
  });
});

it.each([null, { id: 'agent-a' }])(
  'leaves model missing when the bound agent is unavailable',
  async (agent) => {
    const getConvo = jest.fn().mockResolvedValue({ endpoint: 'agents', agent_id: 'agent-a' });
    const getAgent = jest.fn().mockResolvedValue(agent);
    await expect(
      getVoiceConversationIdentity(getConvo, getAgent, 'owner', 'chat'),
    ).resolves.toEqual({
      endpoint: 'agents',
      model: undefined,
      agentId: 'agent-a',
    });
  },
);

it('retains the saved model and never looks up another agent for openAI', async () => {
  const getConvo = jest.fn().mockResolvedValue({ endpoint: 'openAI', model: 'saved-model' });
  const getAgent = jest.fn();
  await expect(getVoiceConversationIdentity(getConvo, getAgent, 'owner', 'chat')).resolves.toEqual({
    endpoint: 'openAI',
    model: 'saved-model',
    agentId: null,
  });
  expect(getAgent).not.toHaveBeenCalled();
});

it('does not resolve an agent without an owned conversation', async () => {
  const getAgent = jest.fn();
  await expect(
    getVoiceConversationIdentity(async () => null, getAgent, 'owner', 'chat'),
  ).resolves.toBeNull();
  expect(getAgent).not.toHaveBeenCalled();
});

it('uses the existing chat authorization for the exact saved agent', async () => {
  const req = { user: { id: 'owner', role: 'USER' } };
  const getAgent = jest.fn().mockResolvedValue({ _id: 'resource', id: 'agent-a' });
  const authorize = jest.fn().mockResolvedValue(true);
  await expect(canUseBoundVoiceAgent(req, 'agent-a', getAgent, authorize)).resolves.toBe(true);
  expect(authorize).toHaveBeenCalledWith({ agentId: 'agent-a', endpoint: 'agents' });
  authorize.mockResolvedValue(false);
  await expect(canUseBoundVoiceAgent(req, 'agent-a', getAgent, authorize)).resolves.toBe(false);
});

it('rejects missing or mismatched agents before calling the chat authorizer', async () => {
  const authorize = jest.fn();
  const getAgent = jest.fn().mockResolvedValue({ _id: 'resource', id: 'agent-b' });
  await expect(
    canUseBoundVoiceAgent({ user: { id: 'owner', role: 'USER' } }, 'agent-a', getAgent, authorize),
  ).resolves.toBe(false);
  await expect(canUseBoundVoiceAgent({}, 'agent-a', getAgent, authorize)).resolves.toBe(false);
  expect(authorize).not.toHaveBeenCalled();
});
