import express from 'express';
import request from 'supertest';
import { createSocialV2IngestHandler } from './ingestHandler';

describe('Social v2 ingest HTTP boundary', () => {
  const pointer = { schemaVersion: 2, hubMessageId: 'synthetic' };
  const setup = (userId: string | undefined = 'signed-in-user') => {
    const ingest = jest.fn(
      async (_userId: string, _pointer: unknown): Promise<'created' | 'existing'> => 'created',
    );
    const logFailure = jest.fn();
    const handler = createSocialV2IngestHandler({ ingest, logFailure });
    const app = express();
    app.use(express.json());
    app.post('/receive', (req, res) => {
      if (userId) Object.assign(req, { user: { id: userId } });
      void handler(req as Parameters<typeof handler>[0], res);
    });
    return { app, ingest, logFailure };
  };

  it('takes the identity only from the server request and returns no content or token', async () => {
    const { app, ingest } = setup();
    const response = await request(app).post('/receive').send({ pointer });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'created' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(ingest).toHaveBeenCalledWith('signed-in-user', pointer);
  });

  it('rejects identity injection and missing server authentication', async () => {
    const { app, ingest } = setup();
    expect((await request(app).post('/receive').send({ pointer, userId: 'forged' })).status).toBe(
      400,
    );
    expect(ingest).not.toHaveBeenCalled();
    const unauthenticated = setup('');
    expect((await request(unauthenticated.app).post('/receive').send({ pointer })).status).toBe(
      401,
    );
    expect(unauthenticated.ingest).not.toHaveBeenCalled();
  });

  it.each([
    ['INVALID_HUB_V2_POINTER', 400, 'SOCIAL_INVALID_REQUEST'],
    ['SOCIAL_RECIPIENT_UNAUTHORIZED', 403, 'SOCIAL_ACCESS_DENIED'],
    ['HUB_V2_RECIPIENT_SCOPE_MISMATCH', 403, 'SOCIAL_ACCESS_DENIED'],
    ['SOCIAL_INBOX_FORBIDDEN', 403, 'SOCIAL_ACCESS_DENIED'],
    ['SOCIAL_INBOX_CONFLICT', 409, 'SOCIAL_INBOX_CONFLICT'],
    ['secret database diagnostics', 503, 'SOCIAL_INGEST_UNAVAILABLE'],
  ])('maps %s to a safe response', async (error, status, code) => {
    const { app, ingest, logFailure } = setup();
    ingest.mockRejectedValueOnce(new Error(error));
    const response = await request(app).post('/receive').send({ pointer });
    expect(response.status).toBe(status);
    expect(response.body).toEqual({ code });
    if (status === 503) {
      expect(response.text).not.toContain(error);
      expect(logFailure).toHaveBeenCalledWith('[Social] v2 ingest unavailable');
    }
  });
});
