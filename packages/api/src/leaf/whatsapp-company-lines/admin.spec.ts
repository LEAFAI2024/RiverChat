import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { ProjectServicesError, WhatsAppNumberNameError } from '@librechat/data-schemas';
import type { WhatsAppCompanyPolicy } from '@librechat/data-schemas';
import type { Request } from 'express';
import type {
  WhatsAppCompanyLineAdminOptions,
  WhatsAppCompanyLineAdminAuditIntent,
  WhatsAppCompanyLineAdminContext,
  WhatsAppCompanyLineAdminPermission,
  WhatsAppCompanyLineIdentityConfirmationInput,
} from './admin';
import type { PendingWhatsAppCompanyLine, VerifiedPhoneIdentityEvidence } from './types';
import { createWhatsAppCompanyLineAdminRouter } from './admin';
import { verifyWhatsAppCompanyLineIdentity } from './domain';
import { WhatsAppCompanyLineError } from './types';

const tenantId = 'tenant-trusted';
const actorUserId = 'admin-trusted';
const lineId = '12345678-1234-4234-8234-123456789abc';
const providerAccountId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const platformUserId = 'river-user-42';
const platformIdentity = {
  riverUserId: platformUserId,
  leafUserId: 'leaf-user-42',
  displayName: 'Platform user',
};
const reason = 'Company line ownership setup';
const occurredAt = '2026-10-12T01:02:03.000Z';

const pendingLine: PendingWhatsAppCompanyLine = {
  tenantId,
  lineId,
  identityGeneration: 1,
  lifecycle: 'pending_verification',
};

const identityEvidence: VerifiedPhoneIdentityEvidence = {
  verificationStatus: 'verified',
  tenantId,
  lineId,
  identityGeneration: 1,
  providerAccountReference: providerAccountId,
  observedPhoneNumber: '+60164154938',
  observedAt: occurredAt,
  sourceKind: 'wacli_auth_status_v0.20.0',
  sourceReference: `wacli_auth_status_v0.20.0:${providerAccountId}:2026-10-12T01:02:03.000Z`,
  verifiedAt: occurredAt,
  verifiedByUserId: actorUserId,
  verificationReference: 'admin-confirmation-ref',
};

type AdminStore = WhatsAppCompanyLineAdminOptions['store'];

function setup() {
  const ensureReady = jest.fn(async () => undefined);
  const listLines = jest.fn<
    ReturnType<AdminStore['listLines']>,
    Parameters<AdminStore['listLines']>
  >(async () => []);
  const inventoryLegacySources = jest.fn<
    ReturnType<AdminStore['inventoryLegacySources']>,
    Parameters<AdminStore['inventoryLegacySources']>
  >(async () => []);
  const createLine = jest.fn<
    ReturnType<AdminStore['createLine']>,
    Parameters<AdminStore['createLine']>
  >(async (input) => ({
    tenantId: input.tenantId,
    lineId: input.lineId,
    identityGeneration: 1,
    lifecycle: 'pending_verification',
  }));
  const getLine = jest.fn<ReturnType<AdminStore['getLine']>, Parameters<AdminStore['getLine']>>(
    async () => ({
      line: pendingLine,
      createdByUserId: actorUserId,
      createdAt: occurredAt,
    }),
  );
  const verifyIdentity = jest.fn<
    ReturnType<AdminStore['verifyIdentity']>,
    Parameters<AdminStore['verifyIdentity']>
  >(async (_scope, evidence) => verifyWhatsAppCompanyLineIdentity(pendingLine, evidence));
  const policy: WhatsAppCompanyPolicy = {
    receivingEnabled: true,
    dailySummaryEnabled: false,
    timeZone: 'Asia/Singapore',
    revision: 1,
  };
  const getPolicy = jest.fn(async () => policy);
  const setPolicy = jest.fn(async () => policy);
  const accessStore: WhatsAppCompanyLineAdminOptions['accessStore'] = {
    listProjectLines: jest.fn(async () => []),
    configure: jest.fn(async (input) => ({
      groupId: input.groupId,
      lineId: input.lineId,
      enabled: input.enabled,
      isDefault: input.isDefault,
      revision: input.expectedRevision + 1,
    })),
  };
  const registryStore: WhatsAppCompanyLineAdminOptions['registryStore'] = {
    getNumberType: jest.fn(async () => ({
      lineId,
      numberType: 'company' as const,
      revision: 0,
      hasActiveUser: true,
    })),
    setNumberType: jest.fn(async (input) => ({
      lineId: input.lineId,
      numberType: input.numberType,
      revision: input.expectedRevision + 1,
    })),
    getNumberName: jest.fn(async () => ({ lineId, displayName: null, revision: 1 })),
    updateNumberName: jest.fn(async (input) => ({
      lineId: input.lineId,
      displayName: input.displayName,
      revision: input.expectedRevision + 1,
    })),
    listCompanies: jest.fn(async () => []),
    listCompanyNumbers: jest.fn(async () => []),
    listNumberUserAssignments: jest.fn(async () => []),
    listTenantPlatformIdentities: jest.fn(async () => [platformIdentity]),
    getTenantPlatformIdentityBinding: jest.fn(async () => ({
      riverUserId: platformIdentity.riverUserId,
      leafUserId: platformIdentity.leafUserId,
    })),
    listProjects: jest.fn(async () => []),
    listProjectCompanies: jest.fn(async () => []),
    createCompany: jest.fn(async (input) => ({
      companyId: input.companyId,
      name: input.name,
      revision: 1,
      numberIds: [],
    })),
    renameCompany: jest.fn(async (input) => ({
      companyId: input.companyId,
      name: input.name,
      revision: input.expectedRevision + 1,
      numberIds: [],
    })),
    setCompanyNumber: jest.fn(async () => undefined),
    setProjectCompany: jest.fn(async (input) => ({
      groupId: input.groupId,
      companyId: input.companyId,
      enabled: input.enabled,
      revision: input.expectedRevision + 1,
    })),
    assignNumberToUser: jest.fn(async (input) => ({
      lineId: input.lineId,
      userId: input.userId,
      revision: input.expectedRevision + 1,
    })),
  };
  const store: jest.Mocked<AdminStore> = {
    listLines,
    inventoryLegacySources,
    createLine,
    getLine,
    verifyIdentity,
  };
  const resolveTrustedContext = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['resolveTrustedContext']>,
    Parameters<WhatsAppCompanyLineAdminOptions['resolveTrustedContext']>
  >(async () => ({ tenantId, actorUserId }));
  const authorize = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['authorize']>,
    Parameters<WhatsAppCompanyLineAdminOptions['authorize']>
  >(
    async (
      _request: Request,
      _context: WhatsAppCompanyLineAdminContext,
      _permission: WhatsAppCompanyLineAdminPermission,
    ) => true,
  );
  const isEligiblePlatformUser = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['isEligiblePlatformUser']>,
    Parameters<WhatsAppCompanyLineAdminOptions['isEligiblePlatformUser']>
  >(async (_context: WhatsAppCompanyLineAdminContext, _identity) => true);
  const listEligiblePlatformUsers = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['listEligiblePlatformUsers']>,
    Parameters<WhatsAppCompanyLineAdminOptions['listEligiblePlatformUsers']>
  >(async () => []);
  const diagnoseBrowserAccess = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['diagnoseBrowserAccess']>,
    Parameters<WhatsAppCompanyLineAdminOptions['diagnoseBrowserAccess']>
  >(async (_context, input) => ({
    platformUserId: input.platformUserId,
    groupId: input.groupId,
    checks: {
      identityBinding: { result: 'pass' },
      browserUse: { result: 'pass' },
      projectAccessRight: { result: 'pass' },
      projectBrowserEnabled: { result: 'pass' },
    },
    overall: 'available',
  }));
  const listProviderAccounts = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['listProviderAccounts']>,
    Parameters<WhatsAppCompanyLineAdminOptions['listProviderAccounts']>
  >(async () => [{ accountId: providerAccountId, label: 'Personal WhatsApp Live' }]);
  const persistMigrationSnapshot = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['persistMigrationSnapshot']>,
    Parameters<WhatsAppCompanyLineAdminOptions['persistMigrationSnapshot']>
  >(async ({ entry }) => ({
    snapshotId: 'f'.repeat(64),
    ledgerEntryId: entry.ledgerEntryId,
    disposition: entry.disposition,
    inserted: true,
  }));
  const listMigrationLedger = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['listMigrationLedger']>,
    Parameters<WhatsAppCompanyLineAdminOptions['listMigrationLedger']>
  >(async () => []);
  const recordMutationIntent = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['recordMutationIntent']>,
    Parameters<WhatsAppCompanyLineAdminOptions['recordMutationIntent']>
  >(async (_intent: WhatsAppCompanyLineAdminAuditIntent) => undefined);
  const resolveIdentityConfirmation = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['resolveIdentityConfirmation']>,
    Parameters<WhatsAppCompanyLineAdminOptions['resolveIdentityConfirmation']>
  >(async (_input: WhatsAppCompanyLineIdentityConfirmationInput) => identityEvidence);
  const enrollLine = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['enrollLine']>,
    Parameters<WhatsAppCompanyLineAdminOptions['enrollLine']>
  >(async (input) => ({
    tenantId: input.context.tenantId,
    lineId: input.lineId,
    generation: 1,
    accountId: providerAccountId,
    expectedPhoneNumber: input.phoneNumber,
    enrolledByUserId: input.context.actorUserId,
    auditId: randomUUID(),
    lifecycle: 'pending_verification',
  }));
  const projectServices: WhatsAppCompanyLineAdminOptions['projectServices'] = {
    listFilexSettings: jest.fn(async () => []),
    listRiverchatSettings: jest.fn(async () => []),
    listBrowserSettings: jest.fn(async () => []),
    isBrowserEnabled: jest.fn(async () => false),
    setFilexEnabled: async (input: {
      tenantId: string;
      groupId: string;
      enabled: boolean;
      actorUserId: string;
    }) => ({
      groupId: input.groupId,
      enabled: input.enabled,
      resource: null,
      updatedByUserId: input.actorUserId,
      updatedAt: occurredAt,
    }),
    setFilexResource: jest.fn(async (input) => ({
      groupId: input.groupId,
      enabled: false,
      resource: {
        id: `project-${input.groupId}`,
        revision: 1,
        tenantId: input.tenantId,
        groupId: input.groupId,
        ...input.resource,
      },
      updatedByUserId: input.actorUserId,
      updatedAt: occurredAt,
    })),
    setRiverchatEnabled: jest.fn(async (input) => ({
      groupId: input.groupId,
      serviceKey: 'riverchat' as const,
      enabled: input.enabled,
      updatedByUserId: input.actorUserId,
      updatedAt: occurredAt,
    })),
    setBrowserEnabled: jest.fn(async (input) => ({
      groupId: input.groupId,
      serviceKey: 'browser' as const,
      enabled: input.enabled,
      updatedByUserId: input.actorUserId,
      updatedAt: occurredAt,
    })),
  };
  const options: WhatsAppCompanyLineAdminOptions = {
    store,
    projectServices,
    policyStore: { get: getPolicy, set: setPolicy },
    registryStore,
    accessStore,
    listEnrollments: jest.fn(async () => []),
    enrollLine,
    ensureReady,
    resolveTrustedContext,
    authorize,
    isEligiblePlatformUser,
    listEligiblePlatformUsers,
    diagnoseBrowserAccess,
    listProviderAccounts,
    persistMigrationSnapshot,
    listMigrationLedger,
    recordMutationIntent,
    resolveIdentityConfirmation,
  };
  const app = express();
  app.use(express.json());
  app.use('/admin/whatsapp-company-lines', createWhatsAppCompanyLineAdminRouter(options));
  return {
    app,
    store,
    inventoryLegacySources,
    ensureReady,
    resolveTrustedContext,
    authorize,
    isEligiblePlatformUser,
    listEligiblePlatformUsers,
    diagnoseBrowserAccess,
    listProviderAccounts,
    persistMigrationSnapshot,
    listMigrationLedger,
    recordMutationIntent,
    resolveIdentityConfirmation,
    enrollLine,
    getPolicy,
    setPolicy,
    projectServices,
    accessStore,
    registryStore,
  };
}

test('administrator reads and changes an assigned number classification with a recorded audit intent', async () => {
  const state = setup();

  const before = await request(state.app)
    .get(`/admin/whatsapp-company-lines/lines/${lineId}/privacy`)
    .expect(200);
  expect(before.body).toEqual({ lineId, numberType: 'company', revision: 0, hasActiveUser: true });

  const updated = await request(state.app)
    .put(`/admin/whatsapp-company-lines/lines/${lineId}/privacy`)
    .send({ numberType: 'private', expectedRevision: 0 })
    .expect(200);
  expect(updated.body).toEqual({ lineId, numberType: 'private', revision: 1 });
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'number.type',
      tenantId,
      resourceId: lineId,
      changedByUserId: actorUserId,
      reason: 'Administrator action recorded: number.type',
    }),
  );
  expect(state.registryStore.setNumberType).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      lineId,
      numberType: 'private',
      expectedRevision: 0,
      actorUserId,
      reason: 'Administrator action recorded: number.type',
    }),
  );
});

test('administrator enrollment requires an assigned user and forwards the private time zone', async () => {
  const state = setup();
  jest.mocked(state.registryStore.getNumberType).mockResolvedValueOnce({
    lineId,
    numberType: 'private',
    revision: 1,
    hasActiveUser: false,
  });

  const unassigned = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/enrollment`)
    .send({ phoneNumber: '+60164154938', expectedAccountId: null, reason });
  expect(unassigned.status).toBe(409);
  expect(unassigned.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_ASSIGNMENT_REQUIRED');
  expect(state.enrollLine).not.toHaveBeenCalled();

  jest.mocked(state.registryStore.getNumberType).mockResolvedValueOnce({
    lineId,
    numberType: 'private',
    revision: 1,
    hasActiveUser: true,
  });
  const enrolled = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/enrollment`)
    .send({
      phoneNumber: '+60164154938',
      expectedAccountId: null,
      timeZone: 'Asia/Kuala_Lumpur',
      reason,
    })
    .expect(201);
  expect(enrolled.body.enrollment.expectedPhoneNumber).toBe('+60164154938');
  expect(state.enrollLine).toHaveBeenCalledWith(
    expect.objectContaining({
      context: { tenantId, actorUserId },
      lineId,
      timeZone: 'Asia/Kuala_Lumpur',
      reason,
    }),
  );
});

test('administrator reads and changes persisted company policy with trusted scope', async () => {
  const state = setup();
  const before = await request(state.app).get(
    `/admin/whatsapp-company-lines/lines/${lineId}/policy`,
  );
  expect(before.status).toBe(200);
  expect(before.body.policy.timeZone).toBe('Asia/Singapore');
  expect(state.getPolicy).toHaveBeenCalledWith(tenantId, lineId);

  const updated = await request(state.app)
    .put(`/admin/whatsapp-company-lines/lines/${lineId}/policy`)
    .send({
      receivingEnabled: false,
      dailySummaryEnabled: true,
      timeZone: 'Asia/Singapore',
      expectedRevision: 1,
      reason,
    });
  expect(updated.status).toBe(200);
  expect(state.setPolicy).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      lineId,
      receivingEnabled: false,
      dailySummaryEnabled: true,
      expectedRevision: 1,
      changedByUserId: actorUserId,
      reason,
    }),
  );
  expect(state.authorize).toHaveBeenCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'manage',
  );
});

test('ordinary read permission cannot change company policy', async () => {
  const state = setup();
  state.authorize.mockImplementation(
    async (_request, _context, permission) => permission === 'read',
  );
  const response = await request(state.app)
    .put(`/admin/whatsapp-company-lines/lines/${lineId}/policy`)
    .send({
      receivingEnabled: false,
      dailySummaryEnabled: false,
      timeZone: 'UTC',
      expectedRevision: 1,
      reason,
    });
  expect(response.status).toBe(403);
  expect(state.setPolicy).not.toHaveBeenCalled();
});

test('administrator can register and rename an independent Company record', async () => {
  const state = setup();
  const created = await request(state.app)
    .post('/admin/whatsapp-company-lines/companies')
    .send({ name: 'Hillcrest Management', reason });

  expect(created.status).toBe(201);
  expect(created.body.company).toMatchObject({
    name: 'Hillcrest Management',
    revision: 1,
  });
  expect(state.registryStore.createCompany).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      companyId: expect.any(String),
      name: 'Hillcrest Management',
      actorUserId,
      reason,
    }),
  );

  const companyId = created.body.company.companyId as string;
  const renamed = await request(state.app)
    .put(`/admin/whatsapp-company-lines/companies/${companyId}`)
    .send({
      name: 'Hillcrest Property Management',
      expectedRevision: 1,
      reason,
    });

  expect(renamed.status).toBe(200);
  expect(state.registryStore.renameCompany).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      companyId,
      name: 'Hillcrest Property Management',
      expectedRevision: 1,
      actorUserId,
    }),
  );
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
});

test('administrator reads the locally persisted PMS Project directory', async () => {
  const state = setup();
  jest.mocked(state.registryStore.listProjects).mockResolvedValue([
    {
      groupId: '315',
      name: 'Hillcrest',
      sourceScope: 'membership_observation',
      firstObservedAt: occurredAt,
      lastObservedAt: occurredAt,
      activeMemberCount: 1,
      memberUserIds: [platformUserId],
    },
    {
      groupId: '316',
      name: 'River View',
      sourceScope: 'membership_observation',
      firstObservedAt: occurredAt,
      lastObservedAt: occurredAt,
      activeMemberCount: 1,
      memberUserIds: [platformUserId],
    },
  ]);
  jest.mocked(state.projectServices.listRiverchatSettings).mockResolvedValue([
    {
      groupId: '315',
      serviceKey: 'riverchat',
      enabled: true,
      updatedByUserId: actorUserId,
      updatedAt: occurredAt,
    },
  ]);
  const response = await request(state.app).get('/admin/whatsapp-company-lines/projects');

  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    projects: [
      {
        groupId: '315',
        name: 'Hillcrest',
        sourceScope: 'membership_observation',
        firstObservedAt: occurredAt,
        lastObservedAt: occurredAt,
        activeMemberCount: 1,
        memberUserIds: [platformUserId],
        filexEnabled: false,
        filexResource: null,
        services: {
          riverchat: {
            status: 'enabled',
            enabled: true,
            updatedByUserId: actorUserId,
            updatedAt: occurredAt,
          },
        },
      },
      {
        groupId: '316',
        name: 'River View',
        sourceScope: 'membership_observation',
        firstObservedAt: occurredAt,
        lastObservedAt: occurredAt,
        activeMemberCount: 1,
        memberUserIds: [platformUserId],
        filexEnabled: false,
        filexResource: null,
        services: {
          riverchat: {
            status: 'not_configured',
            enabled: false,
            updatedByUserId: null,
            updatedAt: null,
          },
        },
      },
    ],
    sourceCoverage: 'verified_user_membership_observations',
  });
  expect(state.registryStore.listProjects).toHaveBeenCalledWith(tenantId);
  expect(state.projectServices.listRiverchatSettings).toHaveBeenCalledWith(tenantId);
});

test('v2 administrator reads complete RiverChat Project service state independently', async () => {
  const state = setup();
  jest.mocked(state.registryStore.listProjects).mockResolvedValue([
    {
      groupId: '315',
      name: 'Hillcrest',
      sourceScope: 'membership_observation',
      firstObservedAt: occurredAt,
      lastObservedAt: occurredAt,
      activeMemberCount: 1,
      memberUserIds: [platformUserId],
    },
    {
      groupId: '316',
      name: 'River View',
      sourceScope: 'membership_observation',
      firstObservedAt: occurredAt,
      lastObservedAt: occurredAt,
      activeMemberCount: 1,
      memberUserIds: [platformUserId],
    },
  ]);
  jest.mocked(state.projectServices.listRiverchatSettings).mockResolvedValue([
    {
      groupId: '315',
      serviceKey: 'riverchat',
      enabled: true,
      updatedByUserId: actorUserId,
      updatedAt: occurredAt,
    },
  ]);

  const response = await request(state.app).get(
    '/admin/whatsapp-company-lines/v2/projects/services/riverchat',
  );

  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    projects: [
      {
        groupId: '315',
        service: {
          status: 'enabled',
          enabled: true,
          updatedByUserId: actorUserId,
          updatedAt: occurredAt,
        },
      },
      {
        groupId: '316',
        service: {
          status: 'not_configured',
          enabled: false,
          updatedByUserId: null,
          updatedAt: null,
        },
      },
    ],
    sourceCoverage: 'verified_user_membership_observations',
  });
  expect(state.authorize).toHaveBeenLastCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'read',
  );
  expect(state.projectServices.listFilexSettings).not.toHaveBeenCalled();
});

test('administrator reads and updates the Browser service switch per Project', async () => {
  const state = setup();
  jest.mocked(state.registryStore.listProjects).mockResolvedValue([
    {
      groupId: '315',
      name: 'Hillcrest',
      sourceScope: 'membership_observation',
      firstObservedAt: occurredAt,
      lastObservedAt: occurredAt,
      activeMemberCount: 1,
      memberUserIds: [platformUserId],
    },
  ]);
  jest.mocked(state.projectServices.listBrowserSettings).mockResolvedValue([
    {
      groupId: '315',
      serviceKey: 'browser',
      enabled: true,
      updatedByUserId: actorUserId,
      updatedAt: occurredAt,
    },
  ]);
  const listed = await request(state.app).get(
    '/admin/whatsapp-company-lines/v2/projects/services/browser',
  );
  expect(listed.status).toBe(200);
  expect(listed.body.projects).toEqual([
    {
      groupId: '315',
      name: 'Hillcrest',
      service: {
        status: 'enabled',
        enabled: true,
        updatedByUserId: actorUserId,
        updatedAt: occurredAt,
      },
    },
  ]);
  expect(state.projectServices.listBrowserSettings).toHaveBeenCalledWith(tenantId);

  const updated = await request(state.app)
    .put('/admin/whatsapp-company-lines/v2/projects/315/services/browser')
    .send({ enabled: false });
  expect(updated.status).toBe(200);
  expect(updated.body.setting).toMatchObject({
    groupId: '315',
    serviceKey: 'browser',
    enabled: false,
    updatedByUserId: actorUserId,
  });
  expect(state.authorize).toHaveBeenLastCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'manage',
  );
  expect(state.projectServices.setBrowserEnabled).toHaveBeenCalledWith({
    tenantId,
    groupId: '315',
    enabled: false,
    actorUserId,
  });
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'project.browser_service',
      tenantId,
      resourceId: '315',
      changedByUserId: actorUserId,
    }),
  );
});

test('administrator records an explicit RiverChat service switch for one Project', async () => {
  const state = setup();
  const response = await request(state.app)
    .put('/admin/whatsapp-company-lines/projects/315/services/riverchat')
    .send({ enabled: true });

  expect(response.status).toBe(200);
  expect(response.body.setting).toEqual({
    groupId: '315',
    serviceKey: 'riverchat',
    enabled: true,
    updatedByUserId: actorUserId,
    updatedAt: occurredAt,
  });
  expect(state.authorize).toHaveBeenLastCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'manage',
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'project.riverchat_service',
      tenantId,
      resourceId: '315',
      changedByUserId: actorUserId,
    }),
  );
  expect(state.projectServices.setRiverchatEnabled).toHaveBeenCalledWith({
    tenantId,
    groupId: '315',
    enabled: true,
    actorUserId,
  });
});

test('v2 administrator records an explicit RiverChat service switch for one Project', async () => {
  const state = setup();
  const response = await request(state.app)
    .put('/admin/whatsapp-company-lines/v2/projects/315/services/riverchat')
    .send({ enabled: true });

  expect(response.status).toBe(200);
  expect(response.body.setting).toEqual({
    groupId: '315',
    serviceKey: 'riverchat',
    enabled: true,
    updatedByUserId: actorUserId,
    updatedAt: occurredAt,
  });
  expect(state.authorize).toHaveBeenLastCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'manage',
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'project.riverchat_service',
      tenantId,
      resourceId: '315',
      changedByUserId: actorUserId,
    }),
  );
  expect(state.projectServices.setRiverchatEnabled).toHaveBeenCalledWith({
    tenantId,
    groupId: '315',
    enabled: true,
    actorUserId,
  });
});

test('RiverChat service updates validate the request and require manage authorization', async () => {
  const state = setup();

  const invalid = await request(state.app)
    .put('/admin/whatsapp-company-lines/projects/315/services/riverchat')
    .send({ enabled: true, extra: 'not accepted' });
  expect(invalid.status).toBe(400);
  expect(state.projectServices.setRiverchatEnabled).not.toHaveBeenCalled();

  state.authorize.mockResolvedValue(false);
  const forbidden = await request(state.app)
    .put('/admin/whatsapp-company-lines/projects/315/services/riverchat')
    .send({ enabled: true });
  expect(forbidden.status).toBe(403);
  expect(state.projectServices.setRiverchatEnabled).not.toHaveBeenCalled();
});

test('RiverChat service updates fail closed when the Project is not in the tenant', async () => {
  const state = setup();
  jest
    .mocked(state.projectServices.setRiverchatEnabled)
    .mockRejectedValueOnce(new ProjectServicesError('PROJECT_SERVICE_PROJECT_NOT_FOUND'));

  const response = await request(state.app)
    .put('/admin/whatsapp-company-lines/projects/315/services/riverchat')
    .send({ enabled: true });

  expect(response.status).toBe(404);
  expect(response.body).toEqual({
    success: false,
    error_code: 'PROJECT_SERVICE_PROJECT_NOT_FOUND',
    write_allowed: false,
  });
});

test('administrator configures a FileX resource for one Project and keeps it disabled by default', async () => {
  const state = setup();
  const response = await request(state.app)
    .put('/admin/whatsapp-company-lines/projects/315/filex/resource')
    .send({
      serverUrl: 'https://filex.example.com',
      realm: 'lian-shun',
      rootPath: 'Documents://764',
      displayName: 'Lian Shun Documents',
    });

  expect(response.status).toBe(200);
  expect(response.body.setting).toMatchObject({
    groupId: '315',
    enabled: false,
    resource: {
      id: 'project-315',
      revision: 1,
      tenantId,
      groupId: '315',
      serverUrl: 'https://filex.example.com',
      realm: 'lian-shun',
      rootPath: 'Documents://764',
      displayName: 'Lian Shun Documents',
    },
  });
  expect(state.projectServices.setFilexResource).toHaveBeenCalledWith({
    tenantId,
    groupId: '315',
    resource: {
      serverUrl: 'https://filex.example.com',
      realm: 'lian-shun',
      rootPath: 'Documents://764',
      displayName: 'Lian Shun Documents',
    },
    actorUserId,
  });
});

test('administrator reads Company-Number link revisions for safe edits', async () => {
  const state = setup();
  jest
    .mocked(state.registryStore.listCompanyNumbers)
    .mockResolvedValue([{ companyId: randomUUID(), lineId, enabled: true, revision: 3 }]);
  const response = await request(state.app).get('/admin/whatsapp-company-lines/company-numbers');

  expect(response.status).toBe(200);
  expect(response.body.links).toHaveLength(1);
  expect(response.body.links[0]).toEqual({
    companyId: expect.any(String),
    lineId,
    enabled: true,
    revision: 3,
  });
  expect(state.registryStore.listCompanyNumbers).toHaveBeenCalledWith(tenantId);
});

test('administrator reads current Number-to-User assignments', async () => {
  const state = setup();
  jest
    .mocked(state.registryStore.listNumberUserAssignments)
    .mockResolvedValue([{ lineId, userId: platformUserId, revision: 2 }]);

  const response = await request(state.app).get('/admin/whatsapp-company-lines/number-assignments');

  expect(response.status).toBe(200);
  expect(response.body.assignments).toEqual([{ lineId, userId: platformUserId, revision: 2 }]);
  expect(state.registryStore.listNumberUserAssignments).toHaveBeenCalledWith(tenantId);
});

test('administrator assigns a Number directly to an eligible system User', async () => {
  const state = setup();

  const response = await request(state.app)
    .put(`/admin/whatsapp-company-lines/numbers/${lineId}/assignment`)
    .send({ userId: platformUserId, expectedRevision: 0 });

  expect(response.status).toBe(200);
  expect(state.isEligiblePlatformUser).toHaveBeenCalledWith(
    { tenantId, actorUserId },
    platformIdentity,
  );
  expect(state.registryStore.assignNumberToUser).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      lineId,
      userId: platformUserId,
      expectedRevision: 0,
      actorUserId,
      reason: 'Administrator action recorded: number.user_assignment',
    }),
  );
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
});

test('administrator cannot assign a Number to an ineligible system User', async () => {
  const state = setup();
  state.isEligiblePlatformUser.mockResolvedValue(false);

  const response = await request(state.app)
    .put(`/admin/whatsapp-company-lines/numbers/${lineId}/assignment`)
    .send({ userId: platformUserId, expectedRevision: 0, reason });

  expect(response.status).toBe(404);
  expect(response.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USER_NOT_FOUND');
  expect(state.registryStore.assignNumberToUser).not.toHaveBeenCalled();
});

test('administrator links a registered Number and LEAF Project to a Company', async () => {
  const state = setup();
  const companyId = randomUUID();
  const groupId = 'leaf-group-1';
  const numberLink = await request(state.app)
    .put(`/admin/whatsapp-company-lines/companies/${companyId}/numbers/${lineId}`)
    .send({ enabled: true, expectedRevision: 0, reason });
  const projectLink = await request(state.app)
    .put(`/admin/whatsapp-company-lines/projects/${groupId}/companies/${companyId}`)
    .send({ enabled: true, expectedRevision: 0, reason });

  expect(numberLink.status).toBe(200);
  expect(projectLink.status).toBe(200);
  expect(state.registryStore.setCompanyNumber).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId, companyId, lineId, enabled: true }),
  );
  expect(state.registryStore.setProjectCompany).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId, companyId, groupId, enabled: true }),
  );
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
});

test('read-only administrator cannot mutate Company or Project relationships', async () => {
  const state = setup();
  state.authorize.mockImplementation(
    async (_request, _context, permission) => permission === 'read',
  );
  const response = await request(state.app)
    .post('/admin/whatsapp-company-lines/companies')
    .send({ name: 'Unauthorized Company', reason });

  expect(response.status).toBe(403);
  expect(state.registryStore.createCompany).not.toHaveBeenCalled();
});

beforeEach(() => jest.clearAllMocks());

it('waits for company-line schema readiness before serving admin data', async () => {
  const state = setup();

  const result = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(result.status).toBe(200);
  expect(state.ensureReady).toHaveBeenCalledTimes(1);
});

it('fails closed when company-line schema readiness fails', async () => {
  const state = setup();
  state.ensureReady.mockRejectedValue(new Error('metadata schema unavailable'));

  const result = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAVAILABLE',
    write_allowed: false,
  });
  expect(state.resolveTrustedContext).not.toHaveBeenCalled();
});

it('sets no-store and refuses requests without a trusted authenticated context', async () => {
  const state = setup();
  state.resolveTrustedContext.mockResolvedValue(null);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(result.status).toBe(401);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAUTHENTICATED',
    write_allowed: false,
  });
  expect(state.store.listLines).not.toHaveBeenCalled();
});

it('refuses an authenticated but unauthorized principal before accessing the store', async () => {
  const state = setup();
  state.authorize.mockResolvedValue(false);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(result.status).toBe(403);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_FORBIDDEN');
  expect(state.store.listLines).not.toHaveBeenCalled();
});

it('uses only the tenant from the trusted server context for line reads', async () => {
  const state = setup();

  const lines = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(lines.status).toBe(200);
  expect(state.store.listLines).toHaveBeenCalledWith(tenantId);
});

it('lists only provider account identifiers and labels in a no-store response', async () => {
  const state = setup();

  const result = await request(state.app).get('/admin/whatsapp-company-lines/provider-accounts');

  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toEqual({
    accounts: [{ accountId: providerAccountId, label: 'Personal WhatsApp Live' }],
  });
  expect(state.listProviderAccounts).toHaveBeenCalledWith({
    tenantId,
    actorUserId,
  });
  expect(JSON.stringify(result.body)).not.toContain('storePath');
});

it('lists eligible platform users in the trusted company scope with only mapping fields', async () => {
  const state = setup();
  state.listEligiblePlatformUsers.mockResolvedValue([
    { platformUserId, displayName: 'Platform user', role: 'USER' },
  ]);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/users');

  expect(result.status).toBe(200);
  expect(result.body).toEqual({
    users: [{ platformUserId, displayName: 'Platform user', role: 'USER' }],
    offset: 0,
    limit: 50,
    hasMore: false,
  });

  expect(state.listEligiblePlatformUsers).toHaveBeenCalledWith(
    { tenantId, actorUserId },
    [platformIdentity],
    { search: null, offset: 0, limit: 51 },
  );
});

it('limits an exact user lookup to the verified identity in the current tenant', async () => {
  const state = setup();
  state.listEligiblePlatformUsers.mockResolvedValue([
    { platformUserId, displayName: 'Platform user', role: 'USER' },
  ]);
  const result = await request(state.app)
    .get('/admin/whatsapp-company-lines/users')
    .query({ userId: platformUserId });
  expect(result.status).toBe(200);
  expect(result.body.users[0].platformUserId).toBe(platformUserId);
  expect(state.listEligiblePlatformUsers).toHaveBeenCalledWith(
    { tenantId, actorUserId },
    [platformIdentity],
    { search: null, offset: 0, limit: 51 },
  );
});

it('does not resolve a user ID outside the tenant identity list', async () => {
  const state = setup();
  jest.mocked(state.registryStore.listTenantPlatformIdentities).mockResolvedValue([]);
  state.listEligiblePlatformUsers.mockResolvedValue([]);
  const result = await request(state.app)
    .get('/admin/whatsapp-company-lines/users')
    .query({ userId: platformUserId });
  expect(result.status).toBe(200);
  expect(result.body.users).toEqual([]);
  expect(state.listEligiblePlatformUsers).toHaveBeenCalledWith({ tenantId, actorUserId }, [], {
    search: null,
    offset: 0,
    limit: 51,
  });
});

it('returns only the authorized tenant scoped Browser access diagnostics', async () => {
  const state = setup();
  const trustedContext = { tenantId: 'tenant-from-session', actorUserId };
  state.resolveTrustedContext.mockResolvedValue(trustedContext);
  state.diagnoseBrowserAccess.mockResolvedValue({
    platformUserId,
    groupId: '315',
    checks: {
      identityBinding: { result: 'pass' },
      browserUse: { result: 'fail', reasonCode: 'BROWSER_USE_DENIED' },
      projectAccessRight: { result: 'pass' },
      projectBrowserEnabled: { result: 'pass' },
    },
    overall: 'denied',
  });

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/v2/browser-access/diagnostics')
    .send({ platformUserId, groupId: '315' });

  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toEqual({
    platformUserId,
    groupId: '315',
    checks: {
      identityBinding: { result: 'pass' },
      browserUse: { result: 'fail', reasonCode: 'BROWSER_USE_DENIED' },
      projectAccessRight: { result: 'pass' },
      projectBrowserEnabled: { result: 'pass' },
    },
    overall: 'denied',
  });
  expect(JSON.stringify(result.body)).not.toContain(platformIdentity.leafUserId);
  expect(state.diagnoseBrowserAccess).toHaveBeenCalledWith(trustedContext, {
    platformUserId,
    groupId: '315',
  });
});

it('rejects client tenant and LEAF identity fields in Browser diagnostics', async () => {
  const state = setup();

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/v2/browser-access/diagnostics')
    .send({ platformUserId, groupId: '315', tenantId: 'attacker-tenant', leafUserId: 'leaf-x' });

  expect(result.status).toBe(400);
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_REQUEST_INVALID');
  expect(state.diagnoseBrowserAccess).not.toHaveBeenCalled();
});

it('rejects diagnostics for another target identity or Project', async () => {
  const state = setup();
  state.diagnoseBrowserAccess.mockResolvedValue({
    platformUserId: 'other-river-user',
    groupId: 'other-project',
    checks: {
      identityBinding: { result: 'pass' },
      browserUse: { result: 'pass' },
      projectAccessRight: { result: 'pass' },
      projectBrowserEnabled: { result: 'pass' },
    },
    overall: 'available',
  });

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/v2/browser-access/diagnostics')
    .send({ platformUserId, groupId: '315' });

  expect(result.status).toBe(503);
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_BROWSER_DIAGNOSTICS_UNAVAILABLE');
});

it('does not run Browser access diagnostics without READ_USERS authorization', async () => {
  const state = setup();
  state.authorize.mockResolvedValue(false);

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/v2/browser-access/diagnostics')
    .send({ platformUserId, groupId: '315' });

  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_FORBIDDEN');
  expect(state.authorize).toHaveBeenCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'read',
  );
  expect(state.diagnoseBrowserAccess).not.toHaveBeenCalled();
});

it('does not assign a Number to a user without a verified tenant identity', async () => {
  const state = setup();
  jest.mocked(state.registryStore.listTenantPlatformIdentities).mockResolvedValue([]);

  const result = await request(state.app)
    .put(`/admin/whatsapp-company-lines/numbers/${lineId}/assignment`)
    .send({ userId: platformUserId, expectedRevision: 0, reason });

  expect(result.status).toBe(404);
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USER_NOT_FOUND');
  expect(state.isEligiblePlatformUser).not.toHaveBeenCalled();
  expect(state.registryStore.assignNumberToUser).not.toHaveBeenCalled();
});

it('shows read-only legacy inventory and keeps unverified or incomplete scopes quarantined', async () => {
  const state = setup();
  state.inventoryLegacySources.mockResolvedValue([
    {
      sourceScope: {
        tenantId,
        riverUserId: 'legacy-owner',
        accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        sourceId: 'leaf_whatsapp.postgres.v1',
      },
      sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
      inventoryCompleteness: 'incomplete',
      inventoryGaps: [
        {
          source: 'leaf_whatsapp.manual_sends',
          reason: 'source_table_missing',
        },
        { source: 'provider_media', reason: 'external_store_not_inventoried' },
      ],
    },
  ]);

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/migration/inventory')
    .send({ reason: 'Review legacy WhatsApp account scope' });

  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    sourceDataMutated: false,
    ledgerSnapshotsPersisted: true,
    sources: [
      {
        snapshotId: 'f'.repeat(64),
        snapshotInserted: true,
        sourceScope: { tenantId, riverUserId: 'legacy-owner' },
        sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
        inventoryGaps: [
          {
            source: 'leaf_whatsapp.manual_sends',
            reason: 'source_table_missing',
          },
          {
            source: 'provider_media',
            reason: 'external_store_not_inventoried',
          },
        ],
        inventoryCompleteness: 'incomplete',
        disposition: 'quarantined',
        quarantineReasons: ['source_inventory_incomplete', 'identity_evidence_missing'],
        migrationWriteAuthorized: false,
      },
    ],
  });
  expect(state.inventoryLegacySources).toHaveBeenCalledWith(tenantId);
  expect(state.persistMigrationSnapshot).toHaveBeenCalledWith(
    expect.objectContaining({
      inventoriedByUserId: actorUserId,
      observedAt: expect.any(String),
      entry: expect.objectContaining({ disposition: 'quarantined' }),
    }),
  );
  expect(state.authorize).toHaveBeenCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'manage',
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'migration.inventory',
      tenantId,
      changedByUserId: actorUserId,
      reason: 'Review legacy WhatsApp account scope',
    }),
  );
  expect(state.recordMutationIntent.mock.invocationCallOrder[0]).toBeLessThan(
    state.inventoryLegacySources.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
  );
});

it('serves only persisted tenant-scoped migration review entries', async () => {
  const state = setup();
  const entries = [
    {
      snapshotId: 'e'.repeat(64),
      ledgerEntryId: 'ledger-entry',
      sourceScope: {
        tenantId,
        riverUserId: 'former-user',
        accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        sourceId: 'leaf_whatsapp.postgres.v1',
      },
      sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
      inventoryGaps: [],
      inventoryCompleteness: 'incomplete' as const,
      disposition: 'quarantined' as const,
      quarantineReasons: ['source_inventory_incomplete'] as const,
      identityEvidenceStatus: 'missing' as const,
      sourceReadOnly: true as const,
      migrationWriteAuthorized: false as const,
      reviewState: 'read_only' as const,
      inventoriedByUserId: actorUserId,
      observedAt: occurredAt,
    },
  ];
  state.listMigrationLedger.mockResolvedValue(entries);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/migration/ledger');

  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body.entries).toEqual(entries);
  expect(state.listMigrationLedger).toHaveBeenCalledWith(tenantId);
  expect(state.authorize).toHaveBeenCalledWith(
    expect.anything(),
    { tenantId, actorUserId },
    'read',
  );
});

it('does not report an inventory snapshot when ledger persistence fails', async () => {
  const state = setup();
  state.inventoryLegacySources.mockResolvedValue([
    {
      sourceScope: {
        tenantId,
        riverUserId: 'legacy-owner',
        accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        sourceId: 'leaf_whatsapp.postgres.v1',
      },
      sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
      inventoryCompleteness: 'incomplete',
    },
  ]);
  state.persistMigrationSnapshot.mockRejectedValue(new Error('ledger unavailable'));

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/migration/inventory')
    .send({ reason: 'Review legacy WhatsApp account scope' });

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAVAILABLE',
    write_allowed: false,
  });
  expect(result.body.ledgerSnapshotsPersisted).toBeUndefined();
});

it('does not inventory legacy sources when the inventory audit cannot be written', async () => {
  const state = setup();
  state.recordMutationIntent.mockRejectedValue(new Error('audit store unavailable'));

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/migration/inventory')
    .send({ reason: 'Review legacy WhatsApp account scope' });

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAVAILABLE',
    write_allowed: false,
  });
  expect(state.inventoryLegacySources).not.toHaveBeenCalled();
  expect(state.persistMigrationSnapshot).not.toHaveBeenCalled();
});

it('fails closed if the platform user directory returns an invalid identity', async () => {
  const state = setup();
  state.listEligiblePlatformUsers.mockResolvedValue([
    { platformUserId: ' ', displayName: 'Platform user', role: 'USER' },
  ]);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/users');

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USERS_UNAVAILABLE',
    write_allowed: false,
  });
});

it('fails closed if the platform user directory returns an invalid role value', async () => {
  const state = setup();
  state.listEligiblePlatformUsers.mockResolvedValue([
    { platformUserId, displayName: 'Platform user', role: ' ' },
  ]);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/users');

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_PLATFORM_USERS_UNAVAILABLE',
    write_allowed: false,
  });
});

it('rejects unrecognized scope and identity fields in mutation bodies before auditing or writing', async () => {
  const state = setup();

  const result = await request(state.app).post('/admin/whatsapp-company-lines/lines').send({
    displayName: 'Personal line',
    reason,
    tenantId: 'attacker-tenant',
    userId: 'attacker',
  });

  expect(result.status).toBe(400);
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_REQUEST_INVALID');
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
  expect(state.store.createLine).not.toHaveBeenCalled();
});

it('rejects client-supplied VerifiedPhoneIdentityEvidence instead of forwarding it', async () => {
  const state = setup();

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({
      providerAccountId,
      confirmedPhoneNumber: '+60164154938',
      reason,
      evidence: identityEvidence,
    });

  expect(result.status).toBe(400);
  expect(state.store.getLine).not.toHaveBeenCalled();
  expect(state.resolveIdentityConfirmation).not.toHaveBeenCalled();
  expect(state.store.verifyIdentity).not.toHaveBeenCalled();
});

it('requires an explicit provider account before recording identity verification intent', async () => {
  const state = setup();

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(400);
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
  expect(state.resolveIdentityConfirmation).not.toHaveBeenCalled();
  expect(state.store.verifyIdentity).not.toHaveBeenCalled();
});

it('maps scoped missing-record errors to 404 and database conflicts to 409', async () => {
  const state = setup();
  state.store.listLines.mockRejectedValueOnce(
    new WhatsAppCompanyLineError('COMPANY_LINE_NOT_FOUND'),
  );
  const missing = await request(state.app).get('/admin/whatsapp-company-lines/lines');
  state.store.listLines.mockRejectedValueOnce(
    new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT'),
  );
  const conflict = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(missing.status).toBe(404);
  expect(missing.body.error_code).toBe('COMPANY_LINE_NOT_FOUND');
  expect(conflict.status).toBe(409);
  expect(conflict.body.error_code).toBe('DATABASE_WRITE_CONFLICT');
});

it('returns a generic 503 failure when the store or a trusted adapter fails unexpectedly', async () => {
  const state = setup();
  state.store.listLines.mockRejectedValue(new Error('private database details'));

  const result = await request(state.app).get('/admin/whatsapp-company-lines/lines');

  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'WHATSAPP_COMPANY_LINE_ADMIN_UNAVAILABLE',
    write_allowed: false,
  });
  expect(JSON.stringify(result.body)).not.toContain('private database details');
});

it('creates a pending line and records an automatic audit entry first', async () => {
  const state = setup();

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/lines')
    .send({ displayName: 'Sales line' });

  expect(result.status).toBe(201);
  expect(result.body.line).toMatchObject({
    tenantId,
    identityGeneration: 1,
    lifecycle: 'pending_verification',
  });
  expect(result.body.line.lineId).toMatch(/^[\da-f-]{36}$/);
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'line.create_pending',
      tenantId,
      resourceId: result.body.line.lineId,
      changedByUserId: actorUserId,
      reason: 'Administrator action recorded: line.create_pending',
      auditId: result.body.auditId,
    }),
  );
  expect(state.recordMutationIntent.mock.invocationCallOrder[0]).toBeLessThan(
    state.store.createLine.mock.invocationCallOrder[0],
  );
  expect(state.store.createLine).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      createdByUserId: actorUserId,
      lineId: result.body.line.lineId,
    }),
  );
});

it('fails closed when the audit-intent sink cannot record a mutation', async () => {
  const state = setup();
  state.recordMutationIntent.mockRejectedValue(new Error('audit store unavailable'));

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/lines')
    .send({ displayName: 'Sales line' });

  expect(result.status).toBe(503);
  expect(result.body.success).toBe(false);
  expect(state.store.createLine).not.toHaveBeenCalled();
});

it('does not expose the retired staff-profile Number assignment API', async () => {
  const state = setup();

  const staffRead = await request(state.app).get('/admin/whatsapp-company-lines/staff');
  const staffWrite = await request(state.app)
    .put('/admin/whatsapp-company-lines/staff/87654321-4321-4321-8321-abcdefabcdef')
    .send({ displayName: 'Teow', platformUserId, status: 'active', reason });
  const numberWrite = await request(state.app)
    .put(`/admin/whatsapp-company-lines/lines/${lineId}/assignment`)
    .send({ staffProfileId: '87654321-4321-4321-8321-abcdefabcdef', reason });

  expect(staffRead.status).toBe(404);
  expect(staffWrite.status).toBe(404);
  expect(numberWrite.status).toBe(404);
  expect(state.store.listLines).not.toHaveBeenCalled();
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
});

it('resolves identity evidence from the server-owned pending generation and rejects resolver scope spoofing', async () => {
  const state = setup();

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(200);
  expect(state.resolveIdentityConfirmation).toHaveBeenCalledWith(
    expect.objectContaining({
      context: { tenantId, actorUserId },
      pendingLine,
      providerAccountId,
      confirmedPhoneNumber: '+60164154938',
      auditId: expect.any(String),
      reason,
    }),
  );
  expect(state.store.verifyIdentity).toHaveBeenCalledWith({ tenantId, lineId }, identityEvidence);

  state.resolveIdentityConfirmation.mockResolvedValueOnce({
    ...identityEvidence,
    tenantId: 'attacker-tenant',
  });
  const spoofedResolver = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(spoofedResolver.status).toBe(409);
  expect(spoofedResolver.body.error_code).toBe('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
  expect(state.store.verifyIdentity).toHaveBeenCalledTimes(1);
});

it('rejects identity evidence attributed to another actor before persisting it', async () => {
  const state = setup();
  state.resolveIdentityConfirmation.mockResolvedValue({
    ...identityEvidence,
    verifiedByUserId: 'different-user',
  });

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(400);
  expect(result.body.error_code).toBe('IDENTITY_EVIDENCE_INVALID');
  expect(state.store.verifyIdentity).not.toHaveBeenCalled();
});

it('rejects identity evidence for a different provider account before persisting it', async () => {
  const state = setup();
  state.resolveIdentityConfirmation.mockResolvedValue({
    ...identityEvidence,
    providerAccountReference: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  });

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(409);
  expect(result.body.error_code).toBe('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
  expect(state.store.verifyIdentity).not.toHaveBeenCalled();
});

it('rejects resolver evidence whose observed number differs from the administrator confirmation', async () => {
  const state = setup();
  state.resolveIdentityConfirmation.mockResolvedValue({
    ...identityEvidence,
    observedPhoneNumber: '+60164154939',
  });

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(409);
  expect(result.body.error_code).toBe('PHONE_NUMBER_MISMATCH');
  expect(state.store.verifyIdentity).not.toHaveBeenCalled();
});

it('refuses identity confirmation when the server-side line is not pending', async () => {
  const state = setup();
  state.store.getLine.mockResolvedValue({
    line: verifyWhatsAppCompanyLineIdentity(pendingLine, identityEvidence),
    createdByUserId: actorUserId,
    createdAt: occurredAt,
  });

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(409);
  expect(result.body.error_code).toBe('INVALID_LIFECYCLE_TRANSITION');
  expect(state.resolveIdentityConfirmation).not.toHaveBeenCalled();
});

describe('administrator Number display names', () => {
  const endpoint = `/admin/whatsapp-company-lines/lines/${lineId}/display-name`;
  const change = { displayName: 'Operations mobile', expectedRevision: 1 };

  test('reads the name revision and renames under trusted tenant and administrator audit', async () => {
    const state = setup();
    const before = await request(state.app).get(endpoint);
    expect(before.status).toBe(200);
    expect(before.body).toEqual({ lineId, displayName: null, revision: 1 });
    expect(state.registryStore.getNumberName).toHaveBeenCalledWith(tenantId, lineId);
    const result = await request(state.app).put(endpoint).send(change);
    expect(result.status).toBe(200);
    expect(result.body.displayName).toEqual({
      lineId,
      displayName: change.displayName,
      revision: 2,
    });
    expect(state.recordMutationIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'line.display_name.rename',
        resourceId: lineId,
        tenantId,
        changedByUserId: actorUserId,
        reason: 'Administrator action recorded: line.display_name.rename',
      }),
    );
    expect(state.registryStore.updateNumberName).toHaveBeenCalledWith({
      tenantId,
      lineId,
      ...change,
      reason: 'Administrator action recorded: line.display_name.rename',
      auditId: result.body.auditId,
      actorUserId,
    });
    expect(state.recordMutationIntent.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(state.registryStore.updateNumberName).mock.invocationCallOrder[0],
    );
  });

  test('denies an ordinary user without name lookup, audit or write', async () => {
    const state = setup();
    state.authorize.mockResolvedValue(false);
    expect((await request(state.app).get(endpoint)).status).toBe(403);
    expect((await request(state.app).put(endpoint).send(change)).status).toBe(403);
    expect(state.registryStore.getNumberName).not.toHaveBeenCalled();
    expect(state.registryStore.updateNumberName).not.toHaveBeenCalled();
    expect(state.recordMutationIntent).not.toHaveBeenCalled();
  });

  test.each([
    { ...change, displayName: '' },
    { ...change, displayName: '   ' },
    { ...change, displayName: 'bad\0name' },
    { ...change, displayName: 'a'.repeat(201) },
    { ...change, expectedRevision: 0 },
    { ...change, expectedRevision: 2147483647 },
    { ...change, reason: '' },
    { ...change, tenantId: 'other-tenant' },
  ])('rejects an invalid or untrusted payload before writes: %j', async (body) => {
    const state = setup();
    expect((await request(state.app).put(endpoint).send(body)).status).toBe(400);
    expect(state.registryStore.updateNumberName).not.toHaveBeenCalled();
    expect(state.recordMutationIntent).not.toHaveBeenCalled();
  });

  test.each([
    ['DATABASE_WRITE_CONFLICT', 409],
    ['COMPANY_LINE_NOT_FOUND', 404],
    ['NUMBER_NAME_RECORD_INVALID', 503],
    ['NUMBER_NAME_AUDIT_INVALID', 503],
  ] as const)('returns safe %s without exposing internals', async (code, status) => {
    const state = setup();
    jest
      .mocked(state.registryStore.updateNumberName)
      .mockRejectedValue(new WhatsAppNumberNameError(code));
    const result = await request(state.app).put(endpoint).send(change);
    expect(result.status).toBe(status);
    expect(result.body).toEqual({ success: false, error_code: code, write_allowed: false });
  });

  test('stops on audit intent failure and redacts operational write failure', async () => {
    const state = setup();
    state.recordMutationIntent.mockRejectedValue(new Error('secret connection string'));
    const denied = await request(state.app).put(endpoint).send(change);
    expect(denied.status).toBe(503);
    expect(JSON.stringify(denied.body)).not.toContain('secret');
    expect(state.registryStore.updateNumberName).not.toHaveBeenCalled();
    const failed = setup();
    jest
      .mocked(failed.registryStore.updateNumberName)
      .mockRejectedValue(new Error('secret SQL statement'));
    const result = await request(failed.app).put(endpoint).send(change);
    expect(result.status).toBe(503);
    expect(JSON.stringify(result.body)).not.toContain('secret');
  });
});
