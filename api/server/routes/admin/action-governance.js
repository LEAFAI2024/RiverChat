const express = require('express');
const { requireJwtAuth } = require('~/server/middleware');
const leaf = require('~/server/services/leaf');

const router = express.Router();
router.use(requireJwtAuth, leaf.actionGovernanceAdminRouter);
module.exports = router;
