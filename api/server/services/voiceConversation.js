/** Resolve only the saved conversation and its bound Agent; authorization remains with the caller. */
async function getVoiceConversationIdentity(getConvo, getAgent, userId, conversationId) {
  const conversation = await getConvo(userId, conversationId);
  if (!conversation) return null;
  const agentId = conversation.endpoint === 'agents' ? conversation.agent_id : null;
  let model = conversation.model;
  if (!model && agentId) {
    const agent = await getAgent({ id: agentId });
    if (agent?.id === agentId) model = agent.model;
  }
  return { endpoint: conversation.endpoint, model, agentId };
}

async function canUseBoundVoiceAgent(req, agentId, getAgent, authorize) {
  if (!req.user?.id || !req.user.role || !agentId) return false;
  const agent = await getAgent({ id: agentId });
  if (!agent?._id || agent.id !== agentId) return false;
  return authorize({ agentId, endpoint: 'agents' });
}

module.exports = { getVoiceConversationIdentity, canUseBoundVoiceAgent };
