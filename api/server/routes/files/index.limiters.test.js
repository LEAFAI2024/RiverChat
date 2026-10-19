const express = require('express');
const request = require('supertest');

const hits = { uploadIp: 0, uploadUser: 0, usage: 0 };
const mockAccountAuthorization = jest.fn();
const mockSpeechHandler = jest.fn((req, res) => res.status(200).json({ text: 'Test transcript' }));
const mockAudioUpload = jest.fn((req, res, next) => next());
const mockJwtAuthentication = jest.fn();

jest.mock('~/server/middleware', () => ({
  createFileLimiters: jest.fn(() => ({
    fileUploadIpLimiter: (req, res, next) => {
      hits.uploadIp++;
      next();
    },
    fileUploadUserLimiter: (req, res, next) => {
      hits.uploadUser++;
      next();
    },
  })),
  createFileUsageLimiter: jest.fn(() => (req, res, next) => {
    hits.usage++;
    next();
  }),
  createSTTLimiters: jest.fn(() => ({
    sttIpLimiter: (req, res, next) => next(),
    sttUserLimiter: (req, res, next) => next(),
  })),
  configMiddleware: (req, res, next) => {
    req.config = { fileStrategy: 'local', paths: { uploads: '/tmp', images: '/tmp' } };
    next();
  },
  requireJwtAuth: (...args) => mockJwtAuthentication(...args),
  uaParser: (req, res, next) => next(),
  checkBan: (req, res, next) => next(),
}));

jest.mock('~/server/services/leaf', () => ({
  authorizeWhatsAppTranscription: (...args) => mockAccountAuthorization(...args),
}));
jest.mock('@librechat/api', () => ({
  restoreTenantContextFromReq: (_req, _res, next) => next(),
}));
jest.mock('~/server/services/Files/Audio', () => ({
  speechToText: (...args) => mockSpeechHandler(...args),
}));

jest.mock('./multer', () => ({
  createMulterInstance: jest.fn(async () => ({
    single: jest.fn(
      () =>
        (...args) =>
          mockAudioUpload(...args),
    ),
  })),
}));

const okRouter = (paths) => {
  const router = express.Router();
  for (const path of paths) {
    router.post(path, (req, res) => res.status(200).json({ ok: true }));
  }
  return router;
};

jest.mock('./files', () => {
  const express = require('express');
  const router = express.Router();
  router.post('/', (req, res) => res.status(200).json({ ok: true }));
  router.post('/usage', (req, res) => res.status(200).json({ ok: true }));
  return router;
});

jest.mock('./images', () => okRouter(['/']));
jest.mock('./avatar', () => okRouter(['/']));
jest.mock('./speech', () => okRouter(['/stt']));

jest.mock('~/server/routes/agents/v1', () => ({
  avatar: okRouter(['/:agent_id/avatar/']),
}));
jest.mock('~/server/routes/assistants/v1', () => ({
  avatar: okRouter(['/:assistant_id/avatar/']),
}));

describe('file route limiter wiring', () => {
  let app;

  beforeAll(async () => {
    const { initialize } = require('./index');
    app = express();
    app.use(express.json());
    app.use('/api/files', await initialize());
  });

  beforeEach(() => {
    hits.uploadIp = 0;
    hits.uploadUser = 0;
    hits.usage = 0;
    mockAccountAuthorization.mockReset().mockResolvedValue(undefined);
    mockSpeechHandler.mockClear();
    mockAudioUpload.mockClear();
    mockJwtAuthentication.mockReset().mockImplementation((req, res, next) => {
      req.user = { id: 'user-1', role: 'USER' };
      next();
    });
  });

  it('meters POST /usage with the usage limiter, never leaving it unlimited', async () => {
    const response = await request(app)
      .post('/api/files/usage')
      .send({ file_ids: ['f1'] });

    expect(response.status).toBe(200);
    expect(hits.usage).toBe(1);
  });

  it('keeps POST /usage off the upload quota', async () => {
    await request(app)
      .post('/api/files/usage')
      .send({ file_ids: ['f1'] });

    expect(hits.uploadIp).toBe(0);
    expect(hits.uploadUser).toBe(0);
  });

  /* Non-strict routing sends `/usage/` to the same handler, so an exact path
   * comparison would bill a trailing-slash client's heartbeats to the upload
   * quota and hand them file-upload violations. */
  it('routes a trailing-slash /usage/ through the usage limiter too', async () => {
    const response = await request(app)
      .post('/api/files/usage/')
      .send({ file_ids: ['f1'] });

    expect(response.status).toBe(200);
    expect(hits.usage).toBe(1);
    expect(hits.uploadIp).toBe(0);
    expect(hits.uploadUser).toBe(0);
  });

  it('still applies the upload limiters to real uploads', async () => {
    await request(app).post('/api/files').send({});

    expect(hits.uploadIp).toBe(1);
    expect(hits.uploadUser).toBe(1);
    expect(hits.usage).toBe(0);
  });

  it('leaves /speech exempt from both limiters', async () => {
    await request(app).post('/api/files/speech/stt').send({});

    expect(hits.uploadIp).toBe(0);
    expect(hits.uploadUser).toBe(0);
    expect(hits.usage).toBe(0);
  });

  it('authorizes the selected WhatsApp account before passing audio to STT', async () => {
    const previous = process.env.LEAF_LOGIN_ENABLED;
    process.env.LEAF_LOGIN_ENABLED = 'true';
    const accountId = '21a1f592-6d7e-4e86-a2b9-f21efea08d43';
    try {
      const response = await request(app).post(`/api/files/speech/whatsapp/${accountId}/stt`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ text: 'Test transcript' });
      expect(mockAccountAuthorization).toHaveBeenCalledWith(expect.any(Object), accountId);
      expect(mockAudioUpload).toHaveBeenCalledTimes(1);
      expect(mockSpeechHandler).toHaveBeenCalledTimes(1);
      expect(mockAccountAuthorization.mock.invocationCallOrder[0]).toBeLessThan(
        mockAudioUpload.mock.invocationCallOrder[0],
      );
      expect(mockAudioUpload.mock.invocationCallOrder[0]).toBeLessThan(
        mockSpeechHandler.mock.invocationCallOrder[0],
      );
    } finally {
      if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = previous;
    }
  });

  it('rejects transcription when the account opt-in is off', async () => {
    const previous = process.env.LEAF_LOGIN_ENABLED;
    process.env.LEAF_LOGIN_ENABLED = 'true';
    mockAccountAuthorization.mockRejectedValue(
      Object.assign(new Error('disabled'), {
        code: 'WHATSAPP_TRANSCRIPTION_DISABLED',
      }),
    );
    try {
      const response = await request(app).post(
        '/api/files/speech/whatsapp/21a1f592-6d7e-4e86-a2b9-f21efea08d43/stt',
      );
      expect(response.status).toBe(403);
      expect(response.body.error_code).toBe('WHATSAPP_TRANSCRIPTION_DISABLED');
      expect(mockAudioUpload).not.toHaveBeenCalled();
      expect(mockSpeechHandler).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = previous;
    }
  });

  it.each([
    ['LEAF_FEATURE_DENIED', 403],
    ['SESSION_INVALID', 401],
    ['WHATSAPP_ACCOUNT_NOT_FOUND', 404],
    ['LEAF_ROLE_LOOKUP_UNAVAILABLE', 503],
    ['WHATSAPP_BINDING_CONFLICT', 503],
    ['WHATSAPP_TRANSCRIPTION_UNAVAILABLE', 503],
  ])('returns %s as %i before upload or STT', async (code, status) => {
    const previous = process.env.LEAF_LOGIN_ENABLED;
    process.env.LEAF_LOGIN_ENABLED = 'true';
    mockAccountAuthorization.mockRejectedValue(
      Object.assign(new Error('Authorization rejected'), { code, status: 200 }),
    );
    try {
      const response = await request(app)
        .post('/api/files/speech/whatsapp/21a1f592-6d7e-4e86-a2b9-f21efea08d43/stt')
        .send({ permissions: { LEAF_WHATSAPP: { USE: true, READ: true } } });

      expect(response.status).toBe(status);
      expect(response.body).toEqual({ success: false, error_code: code });
      expect(mockAccountAuthorization).toHaveBeenCalledTimes(1);
      expect(mockAudioUpload).not.toHaveBeenCalled();
      expect(mockSpeechHandler).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = previous;
    }
  });

  it('does not expose an unknown authorization error code', async () => {
    const previous = process.env.LEAF_LOGIN_ENABLED;
    process.env.LEAF_LOGIN_ENABLED = 'true';
    mockAccountAuthorization.mockRejectedValue(
      Object.assign(new Error('Authorization rejected'), { code: 'INTERNAL_DATABASE_DETAIL' }),
    );
    try {
      const response = await request(app).post(
        '/api/files/speech/whatsapp/21a1f592-6d7e-4e86-a2b9-f21efea08d43/stt',
      );

      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        success: false,
        error_code: 'WHATSAPP_TRANSCRIPTION_UNAVAILABLE',
      });
      expect(mockAudioUpload).not.toHaveBeenCalled();
      expect(mockSpeechHandler).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = previous;
    }
  });

  it('rejects unauthenticated transcription before account authorization or upload', async () => {
    mockJwtAuthentication.mockImplementation((req, res) =>
      res.status(401).json({ error: 'AUTH_REQUIRED' }),
    );
    const response = await request(app).post(
      '/api/files/speech/whatsapp/21a1f592-6d7e-4e86-a2b9-f21efea08d43/stt',
    );

    expect(response.status).toBe(401);
    expect(mockAccountAuthorization).not.toHaveBeenCalled();
    expect(mockAudioUpload).not.toHaveBeenCalled();
    expect(mockSpeechHandler).not.toHaveBeenCalled();
  });
});
