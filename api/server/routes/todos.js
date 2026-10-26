const express = require('express');
const { createTodoHandlers, createLeafFeatureMiddleware } = require('@librechat/api');
const db = require('~/models');
const workspace = require('~/server/controllers/workspace');
const { runAsSystem } = require('@librechat/data-schemas');
const { resolveNativeRequestTenantId } = require('@librechat/api');
const { requireJwtAuth } = require('~/server/middleware');
const { strictConfigMiddleware } = require('~/server/middleware/config/app');

const router = express.Router();
let handlers;
router.use(requireJwtAuth, strictConfigMiddleware);
router.use(
  typeof createLeafFeatureMiddleware === 'function'
    ? createLeafFeatureMiddleware({ getRoleByName: db.getRoleByName }, 'LEAF_TODOS')
    : (_req, res) =>
        res.status(503).json({
          success: false,
          error_code: 'LEAF_FEATURE_GATE_NOT_DEPLOYED',
          write_allowed: false,
        }),
);
router.use((_req, res, next) => {
  // Older pinned runtimes must not crash unrelated login/chat routes on startup.
  // This is an explicit deployment failure, not an empty successful To-Do list.
  if (typeof createTodoHandlers !== 'function') {
    return res.status(503).json({ error: 'TODO_NOT_DEPLOYED' });
  }
  if (!handlers)
    handlers = createTodoHandlers(db, {
      bindExecution: workspace.bindTodoExecution,
      getScope: (req) => ({ userId: req.user.id, tenantId: resolveNativeRequestTenantId(req) }),
      runStorage: runAsSystem,
    });
  next();
});
router.get('/', (req, res, next) => handlers.list(req, res, next));
router.post('/', (req, res, next) => handlers.create(req, res, next));
router.patch('/:id', (req, res, next) => handlers.update(req, res, next));
module.exports = router;
