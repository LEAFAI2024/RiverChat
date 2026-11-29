const express = require('express');
const { createAdminRolesHandlers, createBrowserAccessMutationHandler } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadRoles = requireCapability(SystemCapabilities.READ_ROLES);
const requireManageRoles = requireCapability(SystemCapabilities.MANAGE_ROLES);

const handlers = createAdminRolesHandlers({
  onBrowserAccessMutation: createBrowserAccessMutationHandler(db),
  listRoles: db.listRoles,
  countRoles: db.countRoles,
  getRoleByName: db.getRoleByName,
  getRoleById: db.getRoleById,
  createRoleByName: db.createRoleByName,
  updateRoleByName: db.updateRoleByName,
  updateRoleById: db.updateRoleById,
  renameRoleById: db.renameRoleById,
  renameRoleByName: db.renameRoleByName,
  updateAccessPermissions: db.updateAccessPermissions,
  deleteRoleByName: db.deleteRoleByName,
  findUser: db.findUser,
  findUserIdsByRole: db.findUserIdsByRole,
  updateUsersRoleByIds: db.updateUsersRoleByIds,
  listUsersByRole: db.listUsersByRole,
  listUsersByRoleId: db.listUsersByRoleId,
  countUsersByRoleId: db.countUsersByRoleId,
  roleAllowsMemberScope: db.roleAllowsMemberScope,
  countRolesByNameInScope: db.countRolesByNameInScope,
  countUsersByRole: db.countUsersByRole,
  countUsersByRoleInScope: db.countUsersByRoleInScope,
  deleteConfig: db.deleteConfig,
  deleteAclEntries: db.deleteAclEntries,
  deleteGrantsForPrincipal: db.deleteGrantsForPrincipal,
  prepareAuditLogIndexes: db.prepareAuditLogIndexes,
  recordAuditEntry: db.recordAuditEntry,
  auditFailClosed: process.env.AUDIT_LOG_FAIL_CLOSED === 'true',
  invalidatePromptGroupAccessContext: db.invalidatePromptGroupAccessContext,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/', requireReadRoles, handlers.listRoles);
router.post('/', requireManageRoles, handlers.createRole);
router.get('/by-id/:roleId', requireReadRoles, handlers.getRoleById);
router.patch('/by-id/:roleId', requireManageRoles, handlers.updateRoleById);
router.patch('/by-id/:roleId/permissions', requireManageRoles, handlers.updateRolePermissionsById);
router.get('/by-id/:roleId/members', requireReadRoles, handlers.getRoleMembersById);
router.post('/by-id/:roleId/members', requireManageRoles, handlers.addRoleMemberById);
router.delete('/by-id/:roleId/members/:userId', requireManageRoles, handlers.removeRoleMemberById);
router.get('/:name', requireReadRoles, handlers.getRole);
router.patch('/:name', requireManageRoles, handlers.updateRole);
router.delete('/:name', requireManageRoles, handlers.deleteRole);
router.get('/:name/members', requireReadRoles, handlers.getRoleMembers);
router.post('/:name/members', requireManageRoles, handlers.addRoleMember);
router.delete('/:name/members/:userId', requireManageRoles, handlers.removeRoleMember);

module.exports = router;
