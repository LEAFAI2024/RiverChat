const express = require('express');
const { createOrganizationHandlers, createOrganizationMemberHandlers, createOrganizationJoinHandlers } = require('@librechat/api');
const { runAsSystem } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { readAdministrationAccess, findUser, findUsers } = require('~/models');

const runtime = require('./organizationRuntime');
const handlers = createOrganizationHandlers({
  directory: runtime.directory,
  tenantId: runtime.tenantId,
  readAdministrationAccess,
  reportUnavailable: runtime.reportUnavailable,
});
const router = express.Router();
const userExists = (userId) =>
  runAsSystem(async () => Boolean(await findUser({ _id: userId, agentTriggerDeletionStartedAt: { $exists: false } }, '_id')));
const readUsers = (userIds) =>
  runAsSystem(async () => (await findUsers({ _id: { $in: userIds }, agentTriggerDeletionStartedAt: { $exists: false } }, '_id name email'))
    .map((user) => ({ userId: user._id.toString(), name: user.name?.trim() ? user.name : null, email: user.email?.trim() ? user.email : null })));
const members = createOrganizationMemberHandlers({
  members: runtime.members,
  tenantId: runtime.tenantId,
  scopeExists: runtime.scopeExists,
  readAdministrationAccess,
  userExists,
  readUsers,
  reportUnavailable: runtime.reportUnavailable,
});
const joins = createOrganizationJoinHandlers({ requests: runtime.joinRequests, tenantId: runtime.tenantId, readAdministrationAccess, userExists, readUsers, reportUnavailable: runtime.reportUnavailable });
router.use(requireJwtAuth);
router.get('/join-requests/mine', joins.mine);
router.post('/:companyId/join-requests', joins.submit);
router.get('/:companyId/join-requests', joins.list);
router.post('/:companyId/join-requests/:requestId/decision', joins.decide);
router.get('/:companyId/members', members.list);
router.put('/:companyId/members/:userId', members.update);
router.get('/', handlers.list);
router.post('/', handlers.create);
router.put('/:companyId', handlers.update);
module.exports = router;
