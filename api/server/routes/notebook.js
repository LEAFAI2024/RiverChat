const express = require('express');
const { createNotebookHandlers, createLeafFeatureMiddleware } = require('@librechat/api');
const { getRoleByName } = require('~/models');
const { requireJwtAuth } = require('~/server/middleware');
const router = express.Router();
let handlers;
router.use(requireJwtAuth);
router.use(
  typeof createLeafFeatureMiddleware === 'function'
    ? createLeafFeatureMiddleware({ getRoleByName }, 'LEAF_NOTEBOOK')
    : (_req, res) =>
        res.status(503).json({
          success: false,
          error_code: 'LEAF_FEATURE_GATE_NOT_DEPLOYED',
          write_allowed: false,
        }),
);
router.use((_req, res, next) => {
  if (typeof createNotebookHandlers !== 'function')
    return res.status(503).json({ error: 'NOTEBOOK_NOT_DEPLOYED' });
  if (!handlers) handlers = createNotebookHandlers();
  next();
});
router.get('/', (req, res, next) => handlers.list(req, res, next));
router.get('/categories', (req, res, next) => {
  if (typeof handlers.categories !== 'function') {
    return res.status(503).json({ error: 'NOTEBOOK_ORGANIZATION_NOT_DEPLOYED' });
  }
  return handlers.categories(req, res, next);
});
router.post('/', (req, res, next) => handlers.create(req, res, next));
router.post('/daily', (req, res, next) => {
  if (typeof handlers.generate !== 'function') {
    return res.status(503).json({ error: 'DAILY_LOG_NOT_DEPLOYED' });
  }
  return handlers.generate(req, res, next);
});
router.patch('/:id', (req, res, next) => handlers.update(req, res, next));
router.delete('/:id', (req, res, next) => {
  if (typeof handlers.remove !== 'function') {
    return res.status(503).json({ error: 'NOTEBOOK_ORGANIZATION_NOT_DEPLOYED' });
  }
  return handlers.remove(req, res, next);
});
module.exports = router;
