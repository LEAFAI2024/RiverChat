import express from 'express';
import request from 'supertest';
import { createOnboardingCompanyHandler } from './onboardingCompany';

const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const companyId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const operationId = '22222222-2222-4222-8222-222222222222';
const profile = { kind: 'commercial', legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null };
const intent = { tenantId: 'tenant', companyId, userId, operationId, status: 'pending' as const };
const founders = { create: jest.fn(), read: jest.fn(), complete: jest.fn() };
const bootstrap = jest.fn(); const hasReceipt = jest.fn();
const readAdministrationAccess = jest.fn(async () => ({ userId, ownerUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb', policyRevision: 1, isOwner: false, assignments: [] }));
const app = express(); app.use(express.json());
app.use((req, _res, next) => { if (req.headers['x-test-user']) Object.assign(req, { user: { id: req.headers['x-test-user'] } }); next(); });
app.post('/company', createOnboardingCompanyHandler({ tenantId: () => 'tenant', founders, bootstrap, hasReceipt, readAdministrationAccess, reportFailure: jest.fn() }));
beforeEach(() => { jest.resetAllMocks(); readAdministrationAccess.mockResolvedValue({ userId, ownerUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb', policyRevision: 1, isOwner: false, assignments: [] }); founders.create.mockResolvedValue(intent); founders.read.mockResolvedValue(intent); founders.complete.mockImplementation(async (_t, _c, _u, _o, verify) => { if (!(await verify())) throw new Error('NO_RECEIPT'); return { ...intent, status: 'complete' }; }); hasReceipt.mockResolvedValue(true); bootstrap.mockImplementation(async (_key, verify) => { if (!(await verify())) throw new Error('NO_INTENT'); }); });
const body = { companyId, operationId, name: 'Fixture company', profile };
it('derives the founder from the authenticated account and verifies both durable records', async () => {
  await request(app).post('/company').send(body).expect(401);
  await request(app).post('/company').set('x-test-user', userId).send({ ...body, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }).expect(400);
  await request(app).post('/company').set('x-test-user', userId).send(body).expect(200, { companyId, operationId, status: 'complete' });
  expect(founders.create).toHaveBeenCalledWith(expect.objectContaining({ userId, tenantId: 'tenant' }));
  expect(bootstrap).toHaveBeenCalledTimes(1); expect(hasReceipt).toHaveBeenCalledTimes(2);
});
it('never reports success if the Mongo authorization or its receipt is unavailable', async () => {
  bootstrap.mockRejectedValueOnce(new Error('unavailable'));
  await request(app).post('/company').set('x-test-user', userId).send(body).expect(503);
  expect(founders.complete).not.toHaveBeenCalled();
  founders.create.mockResolvedValueOnce({ ...intent, status: 'complete' }); hasReceipt.mockResolvedValueOnce(false);
  await request(app).post('/company').set('x-test-user', userId).send(body).expect(503);
});
