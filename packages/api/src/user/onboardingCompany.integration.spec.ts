import express from 'express';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { createAdministrationMethods, createModels, runAsSystem } from '@librechat/data-schemas';
import { createOrganizationDirectoryRuntime } from '../admin/organizationRuntime';
import { createOnboardingCompanyHandler } from './onboardingCompany';
import { createOnboardingCompleteHandler } from './onboardingComplete';
import { createOrganizationJoinHandlers } from '../admin/organizationJoinRequests';

const mongo = process.env.IDENTITY_TEST_MONGO_URI;
const pg = process.env.IDENTITY_TEST_POSTGRES_URI;
const database = `identity_founder_fixture_${process.pid}`;
const owner = new Types.ObjectId(); const founder = new Types.ObjectId(); const applicant = new Types.ObjectId();
let methods: ReturnType<typeof createAdministrationMethods>;
let runtime: ReturnType<typeof createOrganizationDirectoryRuntime>;
let loseAcknowledgement = true;
let app: express.Express;
beforeAll(async () => {
  if (mongo !== 'mongodb://127.0.0.1:27017/identity_fixture?replicaSet=rs0' || pg !== 'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' || process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-admin-fixture') throw new Error('ISOLATED_FIXTURE_REQUIRED');
  await mongoose.connect(mongo, { dbName: database });
  createModels(mongoose);
  await mongoose.models.User.init();
  await runAsSystem(async () => mongoose.models.User.collection.insertMany([
    { _id: owner, email: 'owner@fixture.invalid', name: 'Owner', provider: 'local', role: 'ADMIN', emailVerified: true, password: 'fixture-only' },
    { _id: founder, email: 'founder@fixture.invalid', name: 'Founder', provider: 'local', role: 'USER', emailVerified: false, password: 'fixture-only' },
    { _id: applicant, email: 'applicant@fixture.invalid', name: 'Applicant', contactPhone: '123456', onboardingStatus: 'required', provider: 'local', role: 'USER', emailVerified: false, password: 'fixture-only' },
  ]));
  methods = createAdministrationMethods(mongoose); await methods.prepareAdministrationIndexes();
  await methods.initializeAdministration({ operationId: 'fixture-owner-001', actorUserId: String(owner), targetUserId: String(owner), reason: 'Isolated fixture' });
  runtime = createOrganizationDirectoryRuntime({ connectionString: pg, tenantId: 'founder-integration-fixture', reportUnavailable: () => {} });
  app = express(); app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { user: { id: String(req.header('x-fixture-actor') || founder) } }); next(); });
  app.post('/company', createOnboardingCompanyHandler({
    tenantId: runtime.tenantId, founders: runtime.founders, readAdministrationAccess: methods.readAdministrationAccess,
    bootstrap: async (...args) => { await methods.bootstrapCompanyFounder(...args); if (loseAcknowledgement) { loseAcknowledgement = false; throw new Error('SIMULATED_LOST_ACK'); } },
    hasReceipt: methods.hasCompanyFounderReceipt, reportFailure: () => {},
  }));
  const joins = createOrganizationJoinHandlers({ requests: runtime.joinRequests, tenantId: runtime.tenantId,
    readAdministrationAccess: methods.readAdministrationAccess,
    userExists: async (id) => Boolean(await mongoose.models.User.collection.findOne({ _id: new Types.ObjectId(id) })),
    readUsers: async (ids) => ids.map((userId) => ({ userId, name: 'Fixture applicant', email: null })),
    reportUnavailable: () => {},
  });
  app.post('/company/:companyId/requests', joins.submit);
  app.post('/company/:companyId/requests/:requestId/decision', joins.decide);
  app.post('/complete', createOnboardingCompleteHandler({
    readProfile: async (id) => mongoose.models.User.collection.findOne<{ name?: string; contactPhone?: string }>({ _id: new Types.ObjectId(id) }),
    hasJoinRequest: async (id, companyId) => (await runtime.joinRequests.listForUser(runtime.tenantId(), id)).some((item) => item.companyId === companyId && (item.status === 'pending' || item.status === 'approved')),
    hasFounderReceipt: (id, companyId, operationId) => methods.hasCompanyFounderReceipt({ tenantId: runtime.tenantId(), companyId, userId: id, operationId }),
    complete: async (id, mode) => Boolean(await mongoose.models.User.collection.findOneAndUpdate({ _id: new Types.ObjectId(id), onboardingStatus: 'required' }, { $set: { onboardingStatus: 'complete', onboardingMode: mode } })),
    reportFailure: () => {},
  }));
});
it('keeps an applicant outside the company until the company administrator approves', async () => {
  loseAcknowledgement = false;
  const companyId = randomUUID(); const operationId = randomUUID(); const requestId = randomUUID();
  const body = { companyId, operationId, name: 'Approval fixture company', profile: { kind: 'commercial', legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null } };
  await request(app).post('/company').send(body).expect(200);
  await request(app).post(`/company/${companyId}/requests`).set('x-fixture-actor', String(applicant)).send({ requestId }).expect(201);
  expect(await runtime.members.list(runtime.tenantId(), companyId)).not.toEqual(expect.arrayContaining([expect.objectContaining({ userId: String(applicant) })]));
  await request(app).post('/complete').set('x-fixture-actor', String(applicant)).send({ mode: 'company', companyId }).expect(200);
  const policyRevision = (await methods.readAdministrationAccess(String(founder))).policyRevision;
  const decision = { userId: String(applicant), decision: 'approved', expectedPolicyRevision: policyRevision, operationId: randomUUID() };
  await request(app).post(`/company/${companyId}/requests/${requestId}/decision`).set('x-fixture-actor', String(applicant)).send(decision).expect(403);
  await request(app).post(`/company/${companyId}/requests/${requestId}/decision`).send(decision).expect(200);
  expect(await runtime.members.list(runtime.tenantId(), companyId)).toEqual(expect.arrayContaining([expect.objectContaining({ userId: String(applicant), active: true })]));
  expect(await methods.listAdministrationAssignments(String(applicant))).toHaveLength(0);
});
afterAll(async () => { await runtime?.close(); await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
it('recovers a lost acknowledgement without duplicate authority or regrant after revocation', async () => {
  loseAcknowledgement = true;
  const companyId = randomUUID(); const operationId = randomUUID();
  const body = { companyId, operationId, name: 'Isolated founder company', profile: { kind: 'commercial', legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null } };
  await request(app).post('/company').send(body).expect(503);
  expect(await runtime.founders.read('founder-integration-fixture', companyId, String(founder), operationId)).toMatchObject({ status: 'pending' });
  await request(app).post('/company').send(body).expect(200);
  expect(await runtime.founders.read('founder-integration-fixture', companyId, String(founder), operationId)).toMatchObject({ status: 'complete' });
  expect(await runtime.members.list('founder-integration-fixture', companyId)).toMatchObject([{ userId: String(founder), active: true }]);
  expect((await methods.listAdministrationAssignments(String(founder))).find((item) => item.scopeId === companyId)).toMatchObject({ scopeType: 'company', scopeId: companyId, active: true, revision: 1 });
  const currentPolicy = await methods.readAdministrationAccess(String(owner));
  await methods.changeAdministrationAssignment({ tenantId: 'founder-integration-fixture', scopeType: 'company', scopeId: companyId, actorUserId: String(owner), targetUserId: String(founder), operationId: randomUUID(), reason: 'Fixture revoke', active: false, expectedAssignmentRevision: 1, expectedPolicyRevision: currentPolicy.policyRevision });
  await request(app).post('/company').send(body).expect(200);
  expect((await methods.listAdministrationAssignments(String(founder))).find((item) => item.scopeId === companyId)).toMatchObject({ active: false, revision: 2 });
});
