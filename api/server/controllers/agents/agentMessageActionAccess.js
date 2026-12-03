const { PermissionBits, ResourceType } = require('librechat-data-provider');

/**
 * Builds the user-level permission check for the one Agent message.create action.
 * The caller supplies the verified identity tenant; this helper never reads tenant or
 * sender authority from request input and never grants Agent configuration EDIT.
 */
const createAgentMessageActionAccess = ({ checkUse, getAgent, checkAgentView }) => {
  if (
    typeof checkUse !== 'function' ||
    typeof getAgent !== 'function' ||
    typeof checkAgentView !== 'function'
  ) {
    throw new Error('AGENT_MESSAGE_ACTION_AUTHORITY_UNAVAILABLE');
  }

  return async (request, input, readRole) => {
    const user = request?.user;
    if (
      user?.provider !== 'leaf' ||
      typeof user.id !== 'string' ||
      !user.id ||
      typeof user.role !== 'string' ||
      !user.role ||
      typeof input?.senderAgentId !== 'string' ||
      !input.senderAgentId ||
      input.senderAgentId.trim() !== input.senderAgentId ||
      typeof input?.tenantId !== 'string' ||
      !input.tenantId ||
      typeof readRole !== 'function'
    ) {
      return false;
    }

    if ((await checkUse(user, readRole)) !== true) return false;
    const agent = await getAgent(input.senderAgentId, input.tenantId);
    if (!agent || agent.tenantId !== input.tenantId || !agent._id) return false;
    return (
      (await checkAgentView({
        user,
        agent,
        requiredPermission: PermissionBits.VIEW,
        resourceType: ResourceType.AGENT,
      })) === true
    );
  };
};

module.exports = { createAgentMessageActionAccess };
