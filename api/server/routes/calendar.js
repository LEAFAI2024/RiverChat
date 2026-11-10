const express = require('express');
const {
  createCalendarHandlers,
  createLeafFeatureMiddleware,
  resolveNativeRequestTenantId,
} = require('@librechat/api');
const { runAsSystem } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { strictConfigMiddleware } = require('~/server/middleware/config/app');
const db = require('~/models');

const router = express.Router();
let handlers;
router.use(requireJwtAuth, strictConfigMiddleware);
router.use(
  typeof createLeafFeatureMiddleware === 'function'
    ? createLeafFeatureMiddleware({ getRoleByName: db.getRoleByName }, 'LEAF_CALENDAR')
    : (_req, res) => res.status(503).json({ error: 'CALENDAR_GATE_NOT_DEPLOYED' }),
);
router.use((req, res, next) => {
  if (typeof createCalendarHandlers !== 'function' || typeof db.listCalendarEvents !== 'function') {
    return res.status(503).json({ error: 'CALENDAR_NOT_DEPLOYED' });
  }
  if (!handlers)
    handlers = createCalendarHandlers(db, {
      getScope: (request) => ({
        userId: request.user.id,
        tenantId: resolveNativeRequestTenantId(request),
      }),
      runStorage: runAsSystem,
    });
  next();
});
router.get('/', (req, res, next) => handlers.list(req, res, next));
router.post('/', (req, res, next) => handlers.create(req, res, next));
router.patch('/:id', (req, res, next) => handlers.update(req, res, next));
router.delete('/:id', (req, res, next) => handlers.remove(req, res, next));
module.exports = router;
