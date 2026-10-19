const express = require('express');
const {
  createFileUsageLimiter,
  createFileLimiters,
  configMiddleware,
  requireJwtAuth,
  uaParser,
  checkBan,
  createSTTLimiters,
} = require('~/server/middleware');
const { restoreTenantContextFromReq } = require('@librechat/api');
const { avatar: asstAvatarRouter } = require('~/server/routes/assistants/v1');
const { avatar: agentAvatarRouter } = require('~/server/routes/agents/v1');
const { createMulterInstance } = require('./multer');

const files = require('./files');
const images = require('./images');
const avatar = require('./avatar');
const speech = require('./speech');
const { speechToText } = require('~/server/services/Files/Audio');

const transcriptionAuthorizationErrors = new Map([
  ['SESSION_INVALID', 401],
  ['LEAF_FEATURE_DENIED', 403],
  ['WHATSAPP_TRANSCRIPTION_DISABLED', 403],
  ['WHATSAPP_ACCOUNT_NOT_FOUND', 404],
  ['LEAF_ROLE_LOOKUP_UNAVAILABLE', 503],
  ['WHATSAPP_BINDING_CONFLICT', 503],
  ['WHATSAPP_TRANSCRIPTION_UNAVAILABLE', 503],
]);

const initialize = async () => {
  const router = express.Router();
  router.use(requireJwtAuth);
  router.use(configMiddleware);
  router.use(checkBan);
  router.use(uaParser);

  const upload = await createMulterInstance();
  const { sttIpLimiter, sttUserLimiter } = createSTTLimiters();
  router.post('/speech/stt', upload.single('audio'), restoreTenantContextFromReq);
  router.post(
    '/speech/whatsapp/:accountId/stt',
    sttIpLimiter,
    sttUserLimiter,
    async (req, res, next) => {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          req.params.accountId,
        )
      ) {
        res.status(400).json({ success: false, error_code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
        return;
      }
      if (process.env.LEAF_LOGIN_ENABLED !== 'true') {
        res.status(503).json({ success: false, error_code: 'WHATSAPP_TRANSCRIPTION_UNAVAILABLE' });
        return;
      }
      try {
        const leaf = require('~/server/services/leaf');
        await leaf.authorizeWhatsAppTranscription(req, req.params.accountId);
        next();
      } catch (error) {
        const code =
          typeof error?.code === 'string' && transcriptionAuthorizationErrors.has(error.code)
            ? error.code
            : 'WHATSAPP_TRANSCRIPTION_UNAVAILABLE';
        res
          .status(transcriptionAuthorizationErrors.get(code) ?? 503)
          .json({ success: false, error_code: code });
      }
    },
    upload.single('audio'),
    restoreTenantContextFromReq,
    speechToText,
  );

  /* Important: speech route must be added before the upload limiters */
  router.use('/speech', speech);

  const { fileUploadIpLimiter, fileUploadUserLimiter } = createFileLimiters();
  const fileUsageLimiter = createFileUsageLimiter();

  /** Non-strict routing means `/usage/` reaches the same handler, so match the
   *  route the way Express does. An exact comparison would push a
   *  trailing-slash request onto the upload quota instead. */
  const isUsagePath = (path) => path.replace(/\/+$/, '') === '/usage';

  /** Apply rate limiters to all POST routes (excluding /speech which is handled
   *  above). `/usage` is a metadata touch, so it gets its own limiter rather
   *  than consuming upload quota, but it is never left unmetered. */
  router.use((req, res, next) => {
    if (req.method !== 'POST' || req.path.startsWith('/speech')) {
      return next();
    }
    if (isUsagePath(req.path)) {
      return fileUsageLimiter(req, res, next);
    }
    return fileUploadIpLimiter(req, res, (err) => {
      if (err) {
        return next(err);
      }
      return fileUploadUserLimiter(req, res, next);
    });
  });

  router.post('/', upload.single('file'), restoreTenantContextFromReq);
  router.post('/images', upload.single('file'), restoreTenantContextFromReq);
  router.post('/images/avatar', upload.single('file'), restoreTenantContextFromReq);
  router.post(
    '/images/agents/:agent_id/avatar',
    upload.single('file'),
    restoreTenantContextFromReq,
  );
  router.post(
    '/images/assistants/:assistant_id/avatar',
    upload.single('file'),
    restoreTenantContextFromReq,
  );

  router.use('/', files);
  router.use('/images', images);
  router.use('/images/avatar', avatar);
  router.use('/images/agents', agentAvatarRouter);
  router.use('/images/assistants', asstAvatarRouter);
  return router;
};

module.exports = { initialize };
