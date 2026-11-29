import express from 'express';
import request from 'supertest';
import { FoundationError } from '../foundation/types';
import { createMatterStatusRouter } from './status';

const id = '00000000-0000-4000-8000-000000000001';
const owner = { tenantId: 't', riverUserId: 'u', leafUserId: 'l', sessionId: 's' };
const row = {
  pendingId: id,
  tenantId: 't',
  actorId: 'u',
  conversationId: 'c',
  sourceProjectId: 'p',
  sourceInstance: 'i',
  target: 'project',
  state: 'ready',
  sourceRevision: 'a'.repeat(64),
  captureDigest: 'b'.repeat(64),
};
function setup() {
  const getMatterPending = jest.fn().mockResolvedValue(row);
  const sourceAccess = jest.fn().mockResolvedValue({ owner, projectId: 'p' });
  const app = express();
  app.use(
    createMatterStatusRouter({
      requireAuth: (_req, _res, next) => next(),
      owner: async () => owner,
      sourceAccess,
      sourceInstance: 'i',
      pending: { getMatterPending } as never,
    }),
  );
  return { app, getMatterPending, sourceAccess };
}
it('returns only durable status after owner and source revalidation', async () => {
  const { app, getMatterPending, sourceAccess } = setup();
  const res = await request(app).get(`/${id}`);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    status: 'pending',
    conversationId: 'c',
    target: 'project',
    projectId: 'p',
  });
  expect(res.headers['cache-control']).toBe('no-store');
  expect(getMatterPending).toHaveBeenCalledWith({ tenantId: 't', actorId: 'u', pendingId: id });
  expect(sourceAccess).toHaveBeenCalledTimes(2);
});
it.each([
  ['completed', 'complete'],
  ['failed', 'failed'],
  ['awaiting', 'pending'],
])('maps %s', async (state, status) => {
  const { app, getMatterPending } = setup();
  getMatterPending.mockResolvedValue({ ...row, state });
  expect((await request(app).get(`/${id}`)).body).toEqual({
    status,
    conversationId: 'c',
    target: 'project',
    projectId: 'p',
  });
});
it('maps observation failures to failed and hides Project in personal scope', async () => {
  const { app, getMatterPending } = setup();
  getMatterPending.mockResolvedValue({
    ...row,
    state: 'failed',
    failureCode: 'OBSERVATION_INVALID',
    target: 'personal',
  });
  expect((await request(app).get(`/${id}`)).body).toEqual({
    status: 'failed',
    conversationId: 'c',
    target: 'personal',
    projectId: null,
  });
});
it('does not report completion if durable capture proof is missing', async () => {
  const { app, getMatterPending } = setup();
  getMatterPending.mockResolvedValue({ ...row, state: 'completed', captureDigest: undefined });
  expect((await request(app).get(`/${id}`)).status).toBe(503);
});
it('continues to report a legacy completed record with its original valid proof', async () => {
  const { app, getMatterPending } = setup();
  getMatterPending.mockResolvedValue({
    ...row,
    state: 'completed',
    captureDigest: undefined,
    legacyCompletionProofValid: true,
  });
  expect((await request(app).get(`/${id}`)).body).toEqual({
    status: 'complete',
    conversationId: 'c',
    target: 'project',
    projectId: 'p',
  });
});
it('does not distinguish missing or revoked source; infrastructure failure is unavailable', async () => {
  const { app, getMatterPending, sourceAccess } = setup();
  getMatterPending.mockResolvedValueOnce(null);
  expect((await request(app).get(`/${id}`)).status).toBe(404);
  sourceAccess.mockRejectedValueOnce(new FoundationError('MATTER_SOURCE_ACCESS_DENIED'));
  expect((await request(app).get(`/${id}`)).status).toBe(404);
  getMatterPending.mockRejectedValueOnce(new Error('database unavailable'));
  expect((await request(app).get(`/${id}`)).status).toBe(503);
});
it('does not return status when source access changes during the request', async () => {
  const { app, sourceAccess } = setup();
  sourceAccess
    .mockResolvedValueOnce({ owner, projectId: 'p' })
    .mockResolvedValueOnce({ owner, projectId: 'other' });
  expect((await request(app).get(`/${id}`)).status).toBe(404);
});
