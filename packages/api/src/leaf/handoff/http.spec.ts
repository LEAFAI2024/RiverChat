import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import {
  WorkHandoffClaimNotCurrentError,
  WorkHandoffDraftConflictError,
} from '@librechat/data-schemas';
import type { LeafHttpOptions } from '../login/http';
import type { WorkHandoffService } from './service';
import { FoundationError } from '../foundation/types';
import { createLeafRouter } from '../login/http';

const owner = {
  tenantId: 'tenant-one',
  riverUserId: '507f1f77bcf86cd799439011',
  leafUserId: '11',
  sessionId: 'session-one',
};
const handoffId = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const draftId = 'e2ef7357-5452-4011-8e9b-975905cc3224';
const claimToken = '8247852a-9112-4363-93b9-d39f8da092a8';
const origin = 'https://fixture.example';

function setup(
  resolveHandoffs?: () => Promise<WorkHandoffService>,
  adminControls?: LeafHttpOptions['handoffAdminControls'],
  adminListControls?: LeafHttpOptions['handoffAdminListControls'],
) {
  const service = {
    create: jest.fn(async () => ({ id: handoffId, status: 'pending' })),
    read: jest.fn(async () => ({ id: handoffId, status: 'pending' })),
    readAdministrative: jest.fn(async () => ({ id: handoffId, instruction: 'Private handoff' })),
    listAdministrative: jest.fn(async () => ({ records: [{ id: handoffId, status: 'pending' }] })),
    listReceived: jest.fn(async () => ({ records: [], nextCursor: undefined })),
    listSent: jest.fn(async () => ({ records: [], nextCursor: undefined })),
    claim: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, status: 'running' },
      claimToken,
    })),
    saveDraft: jest.fn(async () => ({ id: draftId, committed: true })),
    complete: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, status: 'completed' },
    })),
    cancel: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, status: 'cancelled' },
    })),
    pause: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, status: 'paused' },
    })),
    resume: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, status: 'pending' },
    })),
    readSent: jest.fn(async () => ({
      id: handoffId,
      status: 'pending',
      instruction: 'Supervisor only',
    })),
    readSentResult: jest.fn(async () => ({
      handoffId,
      groupId: '764',
      workOrderId: '1164',
      draftId,
      content: 'Unsent supervisor draft',
      createdAt: '2026-10-22T01:00:00.000Z',
      deliveryState: 'unverified',
    })),
    revisePending: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, revision: 1 },
    })),
    reassignPending: jest.fn(async () => ({
      status: 'updated',
      record: { id: handoffId, revision: 1, recipientUserId: '507f1f77bcf86cd799439088' },
    })),
    eligibleForSent: jest.fn(async () => ({
      groupId: '764',
      workOrderId: '1164',
      recipientAgentId: 'agent-b',
      completeness: 'source_limited',
      limit: 200,
      recipients: [
        { userId: '507f1f77bcf86cd799439088', leafUserId: '22', name: 'Verified colleague' },
      ],
    })),
    eligibleRecipients: jest.fn(async () => ({
      groupId: '764',
      workOrderId: '1164',
      recipientAgentId: 'agent-b',
      completeness: 'source_limited',
      limit: 200,
      recipients: [
        { userId: '507f1f77bcf86cd799439088', leafUserId: '22', name: 'Verified colleague' },
      ],
    })),
  };
  const context = jest.fn(async (_nativeId: string, sessionId: string) => {
    if (sessionId !== 'session-one') throw new FoundationError('SESSION_INVALID');
    return owner;
  });
  const app = express();
  app.use(express.json(), cookieParser());
  app.use(
    '/api/auth/leaf',
    createLeafRouter({
      conversations: {} as LeafHttpOptions['conversations'],
      drafts: {} as LeafHttpOptions['drafts'],
      bridge: { context } as unknown as LeafHttpOptions['bridge'],
      foundation: {} as LeafHttpOptions['foundation'],
      handoffs: resolveHandoffs ?? (service as unknown as WorkHandoffService),
      handoffAdminControls: adminControls,
      handoffAdminListControls: adminListControls,
      publicOrigin: origin,
      secureCookies: true,
      ready: Promise.resolve(),
      loginReady: Promise.resolve(),
      requireAuth: (req, res, next) => {
        if (req.get('Authorization') !== 'Unit native') return void res.sendStatus(401);
        next();
      },
      loginLimiter: (_req, _res, next) => next(),
      checkBan: (_req, _res, next) => next(),
      getNativeUserId: () => 'native-one',
      issueNativeSession: async () => {},
      reportFailure: () => {},
    }),
  );
  const api = (method: 'get' | 'post', path: string) =>
    request(app)
      [method](`/api/auth/leaf/handoffs${path}`)
      .set('Origin', origin)
      .set('Authorization', 'Unit native')
      .set('Cookie', 'leaf_bridge=session-one');
  return { app, api, service, context };
}

it('keeps the administrative full-read route absent unless controls are wired', async () => {
  const f = setup();
  const response = await f.api('get', `/admin/${handoffId}?groupId=764&workOrderId=1164`);
  expect(response.status).toBe(404);
  expect(f.service.readAdministrative).not.toHaveBeenCalled();
});

it('keeps the admin list absent by default and routes scoped discovery when enabled', async () => {
  const disabled = setup();
  expect((await disabled.api('get', '/admin')).status).toBe(404);
  expect(disabled.service.listAdministrative).not.toHaveBeenCalled();
  const controls = { authorize: jest.fn(), audit: jest.fn() };
  const enabled = setup(undefined, undefined, () => controls);
  const response = await enabled.api('get', '/admin?groupId=764');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ records: [{ id: handoffId, status: 'pending' }] });
  expect(enabled.service.listAdministrative).toHaveBeenCalledWith(
    owner,
    { groupId: '764', cursor: undefined },
    controls,
  );
  expect((await enabled.api('get', '/admin?cursor=a&cursor=b')).status).toBe(400);
  expect(enabled.service.listAdministrative).toHaveBeenCalledTimes(1);
  enabled.service.listAdministrative.mockRejectedValueOnce(
    new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE'),
  );
  const failedAudit = await enabled.api('get', '/admin');
  expect(failedAudit.status).toBe(503);
  expect(JSON.stringify(failedAudit.body)).not.toContain(handoffId);
});

it('reports only the current administrative capability without reading handoff records', async () => {
  const disabled = setup();
  expect((await disabled.api('get', '/admin/access')).status).toBe(404);
  const authorize = jest.fn(async () => false);
  const enabled = setup(undefined, undefined, () => ({ authorize, audit: jest.fn() }));
  expect((await enabled.api('get', '/admin/access')).body).toEqual({ allowed: false });
  authorize.mockResolvedValueOnce(true);
  expect((await enabled.api('get', '/admin/access')).body).toEqual({ allowed: true });
  expect(authorize).toHaveBeenCalledWith(owner);
  expect(enabled.service.listAdministrative).not.toHaveBeenCalled();
  expect(enabled.service.readAdministrative).not.toHaveBeenCalled();
});

it('routes an exact administrative read through scoped controls before returning content', async () => {
  const authorize = jest.fn(async () => true);
  const readSource = jest.fn();
  const audit = jest.fn();
  const controls = { authorize, readSource, audit };
  const f = setup(undefined, () => controls);
  const response = await f.api('get', `/admin/${handoffId}?groupId=764&workOrderId=1164`);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ id: handoffId, instruction: 'Private handoff' });
  expect(f.service.readAdministrative).toHaveBeenCalledWith(
    owner,
    { id: handoffId, groupId: '764', workOrderId: '1164' },
    controls,
  );
  const malformed = await f.api('get', `/admin/${handoffId}?groupId=764`);
  expect(malformed.status).toBe(400);
  expect(f.service.readAdministrative).toHaveBeenCalledTimes(1);
});

it('returns no administrative content when the audit/read service fails', async () => {
  const controls = { authorize: jest.fn(), readSource: jest.fn(), audit: jest.fn() };
  const f = setup(undefined, () => controls);
  f.service.readAdministrative.mockRejectedValueOnce(
    new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE'),
  );
  const response = await f.api('get', `/admin/${handoffId}?groupId=764&workOrderId=1164`);
  expect(response.status).toBe(503);
  expect(response.body).toMatchObject({
    success: false,
    error_code: 'WORK_HANDOFF_AUDIT_UNAVAILABLE',
  });
  expect(JSON.stringify(response.body)).not.toContain('Private handoff');
});

it('serves only an authenticated recipient queue and rejects malformed cursors', async () => {
  const f = setup();
  const response = await f.api('get', '/received?groupId=764');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ records: [] });
  expect(f.service.listReceived).toHaveBeenCalledWith(owner, '764', undefined);
  const invalid = await f.api('get', '/received?groupId=764&cursor=a&cursor=b');
  expect(invalid.status).toBe(400);
  expect(f.service.listReceived).toHaveBeenCalledTimes(1);
});

it('serves a sender-scoped metadata queue and rejects malformed query values', async () => {
  const f = setup();
  const response = await f.api('get', '/sent?groupId=764');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ records: [] });
  expect(f.service.listSent).toHaveBeenCalledWith(owner, '764', undefined);
  const invalid = await f.api('get', '/sent?groupId=764&cursor=a&cursor=b');
  expect(invalid.status).toBe(400);
  expect(f.service.listSent).toHaveBeenCalledTimes(1);
  const unauthorized = await request(f.app).get('/api/auth/leaf/handoffs/sent?groupId=764');
  expect(unauthorized.status).toBe(401);
});

it('does not read a LEAF session or write when handoff is disabled by deployment config', async () => {
  const f = setup(async () => {
    throw new FoundationError('WORK_HANDOFF_DISABLED');
  });
  const response = await f.api('post', '/').send({ id: handoffId });
  expect(response.status).toBe(404);
  expect(response.body).toMatchObject({
    success: false,
    error_code: 'WORK_HANDOFF_DISABLED',
    write_allowed: false,
  });
  expect(f.context).not.toHaveBeenCalled();
  expect(f.service.create).not.toHaveBeenCalled();
});

it('reports a config read failure as non-success without exposing its diagnostic', async () => {
  const f = setup(async () => {
    throw new Error('synthetic secret config payload');
  });
  const response = await f.api('get', `/received/${handoffId}`);
  expect(response.status).toBe(500);
  expect(response.body.error_code).toBe('LEAF_INTEGRATION_FAILED');
  expect(response.text).not.toContain('synthetic secret config payload');
  expect(f.context).not.toHaveBeenCalled();
  expect(f.service.read).not.toHaveBeenCalled();
});

it('requires native auth, session cookie and same-origin write before dispatch', async () => {
  const f = setup();
  const payload = { id: handoffId };
  expect(
    (await request(f.app).post('/api/auth/leaf/handoffs/').set('Origin', origin).send(payload))
      .status,
  ).toBe(401);
  expect(
    (
      await request(f.app)
        .post('/api/auth/leaf/handoffs/')
        .set('Origin', origin)
        .set('Authorization', 'Unit native')
        .send(payload)
    ).status,
  ).toBe(401);
  expect(
    (
      await request(f.app)
        .post('/api/auth/leaf/handoffs/')
        .set('Origin', 'https://wrong.example')
        .set('Authorization', 'Unit native')
        .set('Cookie', 'leaf_bridge=session-one')
        .send(payload)
    ).status,
  ).toBe(403);
  expect(f.service.create).not.toHaveBeenCalled();
});

it('passes authenticated identity to create, recipient read and claim', async () => {
  const f = setup();
  const payload = { id: handoffId, recipientUserId: '507f191e810c19729de860ea' };
  expect((await f.api('post', '/').send(payload)).status).toBe(201);
  expect(f.service.create).toHaveBeenCalledWith(owner, payload);
  const read = await f.api('get', `/received/${handoffId}`);
  expect(read.status).toBe(200);
  expect(f.service.read).toHaveBeenCalledWith(owner, handoffId);
  const claimed = await f.api('post', `/received/${handoffId}/claim`).send({ revision: 0 });
  expect(claimed.status).toBe(200);
  expect(claimed.body.claimToken).toBe(claimToken);
  expect(f.service.claim).toHaveBeenCalledWith(owner, handoffId, 0);
});

it('validates pending recipient changes before forwarding the authenticated sender', async () => {
  const f = setup();
  const path = `/sent/${handoffId}/recipient`;
  expect((await f.api('post', path).send({ revision: 0, recipientUserId: 'bad' })).status).toBe(
    400,
  );
  expect(f.service.reassignPending).not.toHaveBeenCalled();
  const body = { revision: 0, recipientUserId: '507f1f77bcf86cd799439088' };
  const changed = await f.api('post', path).send(body);
  expect(changed.status).toBe(200);
  expect(changed.body.record.recipientUserId).toBe(body.recipientUserId);
  expect(f.service.reassignPending).toHaveBeenCalledWith(owner, handoffId, body);
  f.service.reassignPending.mockResolvedValueOnce({ status: 'conflict' } as never);
  expect((await f.api('post', path).send(body)).status).toBe(409);
});

it('serves recipient discovery only through authenticated handoff scope', async () => {
  const f = setup();
  const response = await f.api('get', `/sent/${handoffId}/recipients`);
  expect(response.status).toBe(200);
  expect(response.body.recipients).toEqual([
    { userId: '507f1f77bcf86cd799439088', leafUserId: '22', name: 'Verified colleague' },
  ]);
  expect(f.service.eligibleForSent).toHaveBeenCalledWith(owner, handoffId);
  f.service.eligibleForSent.mockRejectedValueOnce(new FoundationError('WORK_HANDOFF_NOT_FOUND'));
  expect((await f.api('get', `/sent/${handoffId}/recipients`)).status).toBe(404);
});

it('discovers eligible recipients before creation only with authenticated, complete scope', async () => {
  const f = setup();
  const path = '/recipients?groupId=764&workOrderId=1164&recipientAgentId=agent-b';
  const response = await f.api('get', path);
  expect(response.status).toBe(200);
  expect(response.body.recipients).toEqual([
    { userId: '507f1f77bcf86cd799439088', leafUserId: '22', name: 'Verified colleague' },
  ]);
  expect(f.service.eligibleRecipients).toHaveBeenCalledWith(owner, '764', '1164', 'agent-b');

  expect((await request(f.app).get(`/api/auth/leaf/handoffs${path}`)).status).toBe(401);
  expect(
    (await request(f.app).get(`/api/auth/leaf/handoffs${path}`).set('Authorization', 'Unit native'))
      .status,
  ).toBe(401);
  expect((await f.api('get', '/recipients?groupId=764&workOrderId=1164')).status).toBe(400);
  expect(
    (
      await f.api(
        'get',
        '/recipients?groupId=764&groupId=772&workOrderId=1164&recipientAgentId=agent-b',
      )
    ).status,
  ).toBe(400);
  expect(f.service.eligibleRecipients).toHaveBeenCalledTimes(1);

  f.service.eligibleRecipients.mockRejectedValueOnce(
    new FoundationError('WORK_HANDOFF_SENDER_NOT_AUTHORIZED'),
  );
  const denied = await f.api('get', path);
  expect(denied.status).toBe(403);
  expect(denied.body.recipients).toBeUndefined();

  f.service.eligibleRecipients.mockRejectedValueOnce(
    new FoundationError('WORK_HANDOFF_RECIPIENT_DISCOVERY_UNAVAILABLE'),
  );
  const unavailable = await f.api('get', path);
  expect(unavailable.status).toBe(503);
  expect(unavailable.body.recipients).toBeUndefined();
});

it('rejects mismatched draft IDs and malformed completion without a write', async () => {
  const f = setup();
  const badDraft = await f.api('post', `/received/${handoffId}/drafts`).send({
    id: draftId,
    handoffId: 'other',
    revision: 1,
    claimToken,
    content: 'Draft',
  });
  expect(badDraft.status).toBe(400);
  expect(badDraft.body.write_allowed).toBe(false);
  expect(f.service.saveDraft).not.toHaveBeenCalled();
  const badCompletion = await f.api('post', `/received/${handoffId}/complete`).send({
    revision: 1,
    claimToken,
    resultRef: 'external-send:fiction',
  });
  expect(badCompletion.status).toBe(400);
  expect(f.service.complete).not.toHaveBeenCalled();
});

it('saves a draft, completes only with a draft reference, and cancels as sender', async () => {
  const f = setup();
  const draft = { id: draftId, handoffId, revision: 1, claimToken, content: 'Supervisor draft' };
  expect((await f.api('post', `/received/${handoffId}/drafts`).send(draft)).status).toBe(201);
  expect(f.service.saveDraft).toHaveBeenCalledWith(owner, draft);
  const done = await f.api('post', `/received/${handoffId}/complete`).send({
    revision: 1,
    claimToken,
    resultRef: `draft:${draftId}`,
  });
  expect(done.status).toBe(200);
  expect(f.service.complete).toHaveBeenCalledWith(
    owner,
    handoffId,
    1,
    claimToken,
    `draft:${draftId}`,
  );
  const cancelled = await f.api('post', `/sent/${handoffId}/cancel`).send({ revision: 2 });
  expect(cancelled.status).toBe(200);
  expect(f.service.cancel).toHaveBeenCalledWith(owner, handoffId, 2);
});

it('reads and revises sender instruction, rejecting malformed payloads and conflicts', async () => {
  const f = setup();
  expect((await f.api('get', `/sent/${handoffId}`)).body.instruction).toBe('Supervisor only');
  expect(f.service.readSent).toHaveBeenCalledWith(owner, handoffId);
  const body = { revision: 0, instruction: 'No resident contact' };
  expect((await f.api('post', `/sent/${handoffId}/instruction`).send(body)).status).toBe(200);
  expect(f.service.revisePending).toHaveBeenCalledWith(owner, handoffId, body);
  const bad = await f.api('post', `/sent/${handoffId}/instruction`).send({ ...body, extra: true });
  expect(bad.status).toBe(400);
  f.service.revisePending.mockResolvedValueOnce({ status: 'conflict' } as never);
  const conflict = await f.api('post', `/sent/${handoffId}/instruction`).send(body);
  expect(conflict.status).toBe(409);
});

it('validates pause/resume revisions and exposes conflicts as non-success', async () => {
  const f = setup();
  const pause = await f.api('post', `/sent/${handoffId}/pause`).send({ revision: 0 });
  expect(pause.status).toBe(200);
  expect(pause.body.record.status).toBe('paused');
  expect(f.service.pause).toHaveBeenCalledWith(owner, handoffId, 0);
  const resume = await f.api('post', `/sent/${handoffId}/resume`).send({ revision: 1 });
  expect(resume.status).toBe(200);
  expect(f.service.resume).toHaveBeenCalledWith(owner, handoffId, 1);
  expect(
    (await f.api('post', `/sent/${handoffId}/pause`).send({ revision: 1, extra: true })).status,
  ).toBe(400);
  f.service.resume.mockResolvedValueOnce({ status: 'conflict' } as never);
  expect((await f.api('post', `/sent/${handoffId}/resume`).send({ revision: 1 })).status).toBe(409);
});

it('serves the authorized sender result as a delivery-unverified draft and fails closed when absent', async () => {
  const f = setup();
  const result = await f.api('get', `/sent/${handoffId}/result`);
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    handoffId,
    draftId,
    deliveryState: 'unverified',
    content: 'Unsent supervisor draft',
  });
  expect(f.service.readSentResult).toHaveBeenCalledWith(owner, handoffId);
  f.service.readSentResult.mockRejectedValueOnce(
    new FoundationError('WORK_HANDOFF_RESULT_UNAVAILABLE'),
  );
  const missing = await f.api('get', `/sent/${handoffId}/result`);
  expect(missing.status).toBe(409);
  expect(missing.body).toMatchObject({
    success: false,
    error_code: 'WORK_HANDOFF_RESULT_UNAVAILABLE',
    write_allowed: false,
  });
  expect(
    (await request(f.app).get(`/api/auth/leaf/handoffs/sent/${handoffId}/result`)).status,
  ).toBe(401);
});

it('maps conflicts and operational failures to non-success without leaking raw errors', async () => {
  const f = setup();
  f.service.claim.mockResolvedValueOnce({ status: 'conflict' } as never);
  const conflict = await f.api('post', `/received/${handoffId}/claim`).send({ revision: 0 });
  expect(conflict.status).toBe(409);
  expect(conflict.body.error_code).toBe('WORK_HANDOFF_CONFLICT');
  f.service.saveDraft.mockRejectedValueOnce(new WorkHandoffClaimNotCurrentError());
  const stale = await f.api('post', `/received/${handoffId}/drafts`).send({
    id: draftId,
    handoffId,
    revision: 1,
    claimToken,
    content: 'Stale draft',
  });
  expect(stale.status).toBe(409);
  expect(stale.body.error_code).toBe('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  f.service.saveDraft.mockRejectedValueOnce(new WorkHandoffDraftConflictError());
  const reused = await f.api('post', `/received/${handoffId}/drafts`).send({
    id: draftId,
    handoffId,
    revision: 1,
    claimToken,
    content: 'Different draft',
  });
  expect(reused.status).toBe(409);
  expect(reused.body.error_code).toBe('WORK_HANDOFF_DRAFT_ID_CONFLICT');
  f.service.read.mockRejectedValueOnce(new Error('secret provider payload'));
  const failed = await f.api('get', `/received/${handoffId}`);
  expect(failed.status).toBe(500);
  expect(failed.text).not.toContain('secret provider payload');
});
