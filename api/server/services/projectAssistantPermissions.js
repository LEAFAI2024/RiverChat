const {
  PermissionBits,
  Permissions,
  PermissionTypes,
  ResourceType,
} = require('librechat-data-provider');

const deniedPermissions = (assistantAvailable, identityResolved) => ({
  view: false,
  use: false,
  assistantAvailable,
  identityResolved,
});

/** Resolve a Project member's effective Agent VIEW and role-level AGENTS.USE separately. */
async function resolveProjectAssistantPermissions(input, deps) {
  const { tenantId, riverUserId, leafUserId, assistantId } = input;
  const agent = await deps.getAgent({ id: assistantId, tenantId }, { id: 1, tenantId: 1, _id: 1 });
  if (!agent || agent.tenantId !== tenantId) {
    return deniedPermissions(false, false);
  }

  const user = await deps.findVerifiedLeafNativeUser({ tenantId, riverUserId, leafUserId });
  if (!user) {
    return deniedPermissions(true, false);
  }

  const roleName = typeof user.role === 'string' && user.role.trim() ? user.role : null;
  const principals = await deps.getUserPrincipals({
    userId: riverUserId,
    role: roleName,
    idOnTheSource: leafUserId,
  });
  const [view, role] = await Promise.all([
    deps.hasPermission(principals, ResourceType.AGENT, agent._id, PermissionBits.VIEW),
    roleName ? deps.getRoleByName(roleName) : Promise.resolve(null),
  ]);

  return {
    view: view === true,
    use: role?.permissions?.[PermissionTypes.AGENTS]?.[Permissions.USE] === true,
    assistantAvailable: true,
    identityResolved: true,
  };
}

module.exports = { resolveProjectAssistantPermissions };
