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

module.exports = { getVoiceConversationIdentity };
