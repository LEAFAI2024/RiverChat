const express = require('express');

const router = express.Router();

if (process.env.LEAF_LOGIN_ENABLED === 'true') {
  const leaf = require('~/server/services/leaf');
  router.use('/work-ids', leaf.workIdPushRouter);
}

module.exports = router;
