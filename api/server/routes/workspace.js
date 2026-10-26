const express = require('express');
const handlers = require('~/server/controllers/workspace');
const { requireJwtAuth } = require('~/server/middleware');
const { strictConfigMiddleware } = require('~/server/middleware/config/app');

const router = express.Router();
router.use(requireJwtAuth, strictConfigMiddleware);
router.get('/settings', handlers.settings);
router.post('/master', handlers.ensureMaster);
router.get('/windows', handlers.list);
router.patch('/windows/:id', handlers.update);
router.post('/dispatch', handlers.dispatch);
module.exports = router;
