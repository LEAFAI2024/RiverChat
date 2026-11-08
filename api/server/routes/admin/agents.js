const express = require('express');
const { z } = require('zod');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const {
  createAgentManagementCreateHandler,
  createAgentManagementReadHandlers,
  createAgentManagementUpdateHandler,
  createLeafAgentAdminScope,
  createLeafAgentRolesHandler,
  createMasterAdminHandlers,
  generateCheckAccess,
  mapMarketplaceListError,
} = require('@librechat/api');
const {
  PermissionTypes,
  Permissions,
  PermissionBits,
  ResourceType,
} = require('librechat-data-provider');
const {
  requireJwtAuth,
  checkBan,
  configMiddleware,
  requireTermsAcceptance,
} = require('~/server/middleware');
const { hasCapability, requireCapability } = require('~/server/middleware/roles/capabilities');
const { checkPermission, findAccessibleResources } = require('~/server/services/PermissionService');
const { createAgent, updateAgent } = require('~/server/controllers/agents/v1');
const db = require('~/models');
const leaf = require('~/server/services/leaf');

const router = express.Router();
const manageAgents = requireCapability(SystemCapabilities.MANAGE_AGENTS);
const managementDeps = {
  getRoleByName: db.getRoleByName,
  getAgentWithVersionCount: db.getAgentWithVersionCount,
  checkPermission,
  hasCapability,
};
const { get: getAgentDetails } = createAgentManagementReadHandlers({
  ...managementDeps,
  findAccessibleResources,
  getAgentManagementListByAccess: db.getAgentManagementListByAccess,
});
const createAgentHandler = createAgentManagementCreateHandler({
  getRoleByName: db.getRoleByName,
  createAgent,
});
const updateAgentHandler = createAgentManagementUpdateHandler({
  ...managementDeps,
  updateAgent,
});
const preventCaching = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
const masterSettings = createMasterAdminHandlers({
  read: leaf.readMasterAgentSetting,
  save: leaf.saveMasterAgentSetting,
  canManageSettings: (req) => leaf.matchesMasterAgentTenant(req.user.tenantId),
  canConfigureAgent: async (req, id) => {
    const tenantId = req.user.tenantId ?? null;
    if (!leaf.matchesMasterAgentTenant(tenantId)) return false;
    return (await db.getAgentWithVersionCount({ id, tenantId })) != null;
  },
  reportFailure: () => logger.error('[/Admin/Agents] Master settings unavailable'),
});

const checkAgentAccess = generateCheckAccess({
  permissionType: PermissionTypes.AGENTS,
  permissions: [Permissions.USE],
  getRoleByName: db.getRoleByName,
});
const listQuery = z.object({
  cursor: z.string().min(1).max(4096).optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(100))
    .optional(),
});

router.use(requireJwtAuth, checkBan, requireCapability(SystemCapabilities.ACCESS_ADMIN));
router.use(
  createLeafAgentAdminScope({
    deploymentTenant: leaf.agentAdminDeploymentTenant,
    hasPlatformAccess: async (user) => {
      const options = { platformOnly: true };
      const [admin, manage] = await Promise.all([
        hasCapability(user, SystemCapabilities.ACCESS_ADMIN, options),
        hasCapability(user, SystemCapabilities.MANAGE_AGENTS, options),
      ]);
      return admin && manage;
    },
  }),
);
router.get(
  '/',
  requireCapability(SystemCapabilities.READ_AGENTS),
  checkAgentAccess,
  async (req, res) => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: 'INVALID_AGENT_LIST_QUERY' });

    try {
      const { id: userId, role, idOnTheSource, tenantId = null } = req.user;
      const canManage = await hasCapability(req.user, SystemCapabilities.MANAGE_AGENTS);
      // Read ACLs directly so lookup failures surface instead of appearing as an empty list.
      const accessibleIds = canManage
        ? null
        : await db.findAccessibleResources(
            await db.getUserPrincipals({ userId, role, idOnTheSource }),
            ResourceType.AGENT,
            PermissionBits.VIEW,
          );
      const { data, has_more, after } = await db.getListAgentsByAccess({
        accessibleIds,
        tenantId,
        otherParams: { tenantId },
        limit: query.data.limit,
        after: query.data.cursor,
      });
      res.set('Cache-Control', 'private, no-store');
      return res.json({
        data: data.map(({ id, _id, name, description }) => ({
          id,
          resourceId: _id?.toString(),
          name,
          description,
        })),
        has_more,
        after,
      });
    } catch (error) {
      const mappedError = mapMarketplaceListError(error);
      if (mappedError) return res.status(mappedError.status).json(mappedError.body);
      logger.error('[/Admin/Agents] Agent list query failed');
      return res.status(500).json({ error: 'AGENT_LIST_UNAVAILABLE' });
    }
  },
);
router.get(
  '/roles',
  manageAgents,
  requireCapability(SystemCapabilities.READ_ROLES),
  preventCaching,
  createLeafAgentRolesHandler({ listRoles: db.listRoles, countRoles: db.countRoles }),
);
router.get('/master', manageAgents, preventCaching, masterSettings.read);
router.put(
  '/master',
  manageAgents,
  requireTermsAcceptance,
  configMiddleware,
  preventCaching,
  masterSettings.save,
);
router.get('/:id', manageAgents, preventCaching, getAgentDetails);
router.post('/', manageAgents, requireTermsAcceptance, configMiddleware, createAgentHandler);
router.patch('/:id', manageAgents, requireTermsAcceptance, configMiddleware, updateAgentHandler);

module.exports = router;
