import express from 'express';
import request from 'supertest';
import { createOrganizationJoinHandlers } from './organizationJoinRequests';

const owner = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const member = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const companyId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const otherCompany = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const operationId = '33333333-3333-4333-8333-333333333333';
const access = { userId: owner, ownerUserId: 'cccccccccccccccccccccccc', isOwner: false, policyRevision: 7, assignments: [{ tenantId: 'tenant', scopeType: 'company' as const, scopeId: companyId, active: true, revision: 1 }] };
const requests = { submit: jest.fn(), listPending: jest.fn(), listForUser: jest.fn(), decide: jest.fn() };
const readAdministrationAccess = jest.fn(async () => access);
const userExists = jest.fn(async () => true);
const readUsers = jest.fn(async (_ids: readonly string[]): Promise<Array<{ userId: string; name: string | null; email: string | null }>> => []);
const app = express();
app.use(express.json());
app.use((req, _res, next) => { if (req.headers['x-test-user']) Object.assign(req, { user: { id: req.headers['x-test-user'] } }); next(); });
const handlers = createOrganizationJoinHandlers({ requests, tenantId: () => 'tenant', readAdministrationAccess, userExists, readUsers, reportUnavailable: jest.fn() });
app.post('/:companyId/requests', handlers.submit);
app.get('/mine', handlers.mine);
app.get('/:companyId/requests', handlers.list);
app.post('/:companyId/requests/:requestId', handlers.decide);
beforeEach(() => { jest.clearAllMocks(); requests.submit.mockResolvedValue({ requestId, companyId, userId: member, status: 'pending' }); requests.listPending.mockResolvedValue([]); requests.listForUser.mockResolvedValue([]); requests.decide.mockResolvedValue({ requestId, companyId, userId: member, status: 'approved' }); });
it('only returns the authenticated user own requests', async () => {
  await request(app).get('/mine').expect(401);
  await request(app).get('/mine?userId=other').set('x-test-user', member).expect(400);
  await request(app).get('/mine').set('x-test-user', member).expect(200);
  expect(requests.listForUser).toHaveBeenCalledWith('tenant', member);
});
it('binds an application to the authenticated user and never accepts an asserted identity', async () => {
  await request(app).post(`/${companyId}/requests`).send({ requestId }).expect(401);
  await request(app).post(`/${companyId}/requests`).set('x-test-user', member).send({ requestId, userId: owner }).expect(400);
  await request(app).post(`/${companyId}/requests`).set('x-test-user', member).send({ requestId }).expect(201);
  expect(requests.submit).toHaveBeenCalledWith({ tenantId: 'tenant', companyId, userId: member, requestId });
  expect(readAdministrationAccess).not.toHaveBeenCalled();
});
it('permits only a current administrator of the exact company to review', async () => {
  await request(app).get(`/${otherCompany}/requests`).set('x-test-user', owner).expect(403);
  await request(app).get(`/${companyId}/requests`).set('x-test-user', owner).expect(200);
  await request(app).post(`/${companyId}/requests/${requestId}`).set('x-test-user', owner).send({ userId: member, decision: 'approved', expectedPolicyRevision: 6, operationId }).expect(409);
  expect(requests.decide).not.toHaveBeenCalled();
  await request(app).post(`/${companyId}/requests/${requestId}`).set('x-test-user', owner).send({ userId: member, decision: 'approved', expectedPolicyRevision: 7, operationId }).expect(200);
  expect(requests.decide).toHaveBeenCalledWith(expect.objectContaining({ userId: member, actorUserId: owner, companyId, policyRevision: 7 }));
});
it('does not expose profiles outside the approved company request set', async () => {
  requests.listPending.mockResolvedValue([{ requestId, companyId, userId: member, status: 'pending' }]);
  readUsers.mockResolvedValueOnce([{ userId: 'dddddddddddddddddddddddd', name: 'Other', email: null }]);
  const response = await request(app).get(`/${companyId}/requests`).set('x-test-user', owner).expect(503);
  expect(JSON.stringify(response.body)).not.toContain('Other');
});
it('rejects a decision immediately after the company administration assignment is revoked', async () => {
  readAdministrationAccess.mockResolvedValueOnce({ ...access, assignments: [] });
  await request(app).post(`/${companyId}/requests/${requestId}`).set('x-test-user', owner)
    .send({ userId: member, decision: 'approved', expectedPolicyRevision: 7, operationId }).expect(403);
  expect(requests.decide).not.toHaveBeenCalled();
});
