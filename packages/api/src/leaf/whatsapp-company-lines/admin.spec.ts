import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { WhatsAppCompanyPolicy } from '@librechat/data-schemas';
import type { Request } from 'express';
import type {
  WhatsAppCompanyLineAdminOptions,
  WhatsAppCompanyLineAdminAuditIntent,
  WhatsAppCompanyLineAdminContext,
  WhatsAppCompanyLineAdminPermission,
  WhatsAppCompanyLineIdentityConfirmationInput,
} from './admin';
import type {
  PendingWhatsAppCompanyLine,
  StaffProfile,
  VerifiedPhoneIdentityEvidence,
} from './types';
import { createWhatsAppCompanyLineAdminRouter } from './admin';
import { verifyWhatsAppCompanyLineIdentity } from './domain';
import { WhatsAppCompanyLineError } from './types';

const tenantId = 'tenant-trusted';
const actorUserId = 'admin-trusted';
const lineId = '12345678-1234-4234-8234-123456789abc';
const providerAccountId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const staffProfileId = '87654321-4321-4321-8321-abcdefabcdef';
const platformUserId = 'river-user-42';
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

const staffProfile: StaffProfile = {
  tenantId,
  staffProfileId,
  displayName: 'Staff member',
  platformUserId,
  status: 'active',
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
  const listStaffProfiles = jest.fn<
    ReturnType<AdminStore['listStaffProfiles']>,
    Parameters<AdminStore['listStaffProfiles']>
  >(async () => []);
  const saveStaffProfile = jest.fn<
    ReturnType<AdminStore['saveStaffProfile']>,
    Parameters<AdminStore['saveStaffProfile']>
  >(async (input) => ({
    tenantId: input.tenantId,
    staffProfileId: input.staffProfileId,
    displayName: input.displayName,
    ...(input.platformUserId === null ? {} : { platformUserId: input.platformUserId }),
    status: input.status,
  }));
  const getLine = jest.fn<ReturnType<AdminStore['getLine']>, Parameters<AdminStore['getLine']>>(
    async () => ({
      line: pendingLine,
      createdByUserId: actorUserId,
      createdAt: occurredAt,
      assignedStaffProfileId: null,
      assignedStaffDisplayName: null,
    }),
  );
  const verifyIdentity = jest.fn<
    ReturnType<AdminStore['verifyIdentity']>,
    Parameters<AdminStore['verifyIdentity']>
  >(async (_scope, evidence) => verifyWhatsAppCompanyLineIdentity(pendingLine, evidence));
  const assignLine = jest.fn<
    ReturnType<AdminStore['assignLine']>,
    Parameters<AdminStore['assignLine']>
  >(async (input) => ({
    auditId: input.auditId,
    tenantId: input.tenantId,
    lineId: input.lineId,
    previousStaffProfileId: null,
    assignedStaffProfileId: input.assignedStaffProfileId,
    changedByUserId: input.changedByUserId,
    reason: input.reason,
    occurredAt: input.occurredAt,
  }));
  const policy: WhatsAppCompanyPolicy = {
    receivingEnabled: true,
    dailySummaryEnabled: false,
    timeZone: 'Asia/Singapore',
    revision: 1,
  };
  const getPolicy = jest.fn(async () => policy);
  const setPolicy = jest.fn(async () => policy);
  const accessStore: WhatsAppCompanyLineAdminOptions['accessStore'] = {
    listGroups: jest.fn(async () => []),
    listProjectLines: jest.fn(async () => []),
    configure: jest.fn(async (input) => ({
      groupId: input.groupId,
      lineId: input.lineId,
      enabled: input.enabled,
      isDefault: input.isDefault,
      revision: input.expectedRevision + 1,
      grants: input.grants,
    })),
  };
  const store: jest.Mocked<AdminStore> = {
    listLines,
    inventoryLegacySources,
    createLine,
    listStaffProfiles,
    saveStaffProfile,
    getLine,
    verifyIdentity,
    assignLine,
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
  >(async (_context: WhatsAppCompanyLineAdminContext, _platformUserId: string) => true);
  const listEligiblePlatformUsers = jest.fn<
    ReturnType<WhatsAppCompanyLineAdminOptions['listEligiblePlatformUsers']>,
    Parameters<WhatsAppCompanyLineAdminOptions['listEligiblePlatformUsers']>
  >(async () => []);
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
  const options: WhatsAppCompanyLineAdminOptions = {
    store,
    policyStore: { get: getPolicy, set: setPolicy },
    accessStore,
    listEnrollments: jest.fn(async () => []),
    enrollLine: jest.fn(async () => ({
      tenantId,
      lineId,
      generation: 1,
      accountId: providerAccountId,
      expectedPhoneNumber: '+12025550123',
      enrolledByUserId: actorUserId,
      auditId: randomUUID(),
      lifecycle: 'pending_verification' as const,
    })),
    ensureReady,
    resolveTrustedContext,
    authorize,
    isEligiblePlatformUser,
    listEligiblePlatformUsers,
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
    listProviderAccounts,
    persistMigrationSnapshot,
    listMigrationLedger,
    recordMutationIntent,
    resolveIdentityConfirmation,
    getPolicy,
    setPolicy,
    accessStore,
  };
}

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

test('Group data grants cannot enable QR pairing', async () => {
  const state = setup();
  const rejected = await request(state.app)
    .put(`/admin/whatsapp-company-lines/groups/hillcrest/lines/${lineId}`)
    .send({
      enabled: true,
      isDefault: false,
      expectedRevision: 0,
      grants: [{ userId: platformUserId, canPair: true }],
      reason,
    });

  expect(rejected.status).toBe(400);
  expect(state.accessStore.configure).not.toHaveBeenCalled();

  const saved = await request(state.app)
    .put(`/admin/whatsapp-company-lines/groups/hillcrest/lines/${lineId}`)
    .send({
      enabled: true,
      isDefault: false,
      expectedRevision: 0,
      grants: [{ userId: platformUserId, canPair: false }],
      reason,
    });

  expect(saved.status).toBe(200);
  expect(state.accessStore.configure).toHaveBeenCalledWith(
    expect.objectContaining({ grants: [{ userId: platformUserId, canPair: false }] }),
  );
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

  const result = await request(state.app).get('/admin/whatsapp-company-lines/staff');

  expect(result.status).toBe(403);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_FORBIDDEN');
  expect(state.store.listStaffProfiles).not.toHaveBeenCalled();
});

it('uses only the tenant from the trusted server context for line and staff reads', async () => {
  const state = setup();

  const lines = await request(state.app).get('/admin/whatsapp-company-lines/lines');
  const staff = await request(state.app).get('/admin/whatsapp-company-lines/staff');

  expect(lines.status).toBe(200);
  expect(staff.status).toBe(200);
  expect(state.store.listLines).toHaveBeenCalledWith(tenantId);
  expect(state.store.listStaffProfiles).toHaveBeenCalledWith(tenantId);
});

it('lists only provider account identifiers and labels in a no-store response', async () => {
  const state = setup();

  const result = await request(state.app).get('/admin/whatsapp-company-lines/provider-accounts');

  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toEqual({
    accounts: [{ accountId: providerAccountId, label: 'Personal WhatsApp Live' }],
  });
  expect(state.listProviderAccounts).toHaveBeenCalledWith({ tenantId, actorUserId });
  expect(JSON.stringify(result.body)).not.toContain('storePath');
});

it('lists eligible platform users in the trusted company scope with only mapping fields', async () => {
  const state = setup();
  state.listEligiblePlatformUsers.mockResolvedValue([
    { platformUserId, displayName: 'Platform user' },
  ]);

  const result = await request(state.app).get('/admin/whatsapp-company-lines/users');

  expect(result.status).toBe(200);
  expect(result.body).toEqual({
    users: [{ platformUserId, displayName: 'Platform user' }],
    offset: 0,
    limit: 50,
    hasMore: false,
  });

  expect(state.listEligiblePlatformUsers).toHaveBeenCalledWith(
    { tenantId, actorUserId },
    { search: null, offset: 0, limit: 51 },
  );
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
        { source: 'leaf_whatsapp.manual_sends', reason: 'source_table_missing' },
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
          { source: 'leaf_whatsapp.manual_sends', reason: 'source_table_missing' },
          { source: 'provider_media', reason: 'external_store_not_inventoried' },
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
    { platformUserId: ' ', displayName: 'Platform user' },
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

it('creates a pending line with server-generated scope and records its reasoned audit intent first', async () => {
  const state = setup();

  const result = await request(state.app)
    .post('/admin/whatsapp-company-lines/lines')
    .send({ displayName: 'Sales line', reason });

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
      reason,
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
    .send({ displayName: 'Sales line', reason });

  expect(result.status).toBe(503);
  expect(result.body.success).toBe(false);
  expect(state.store.createLine).not.toHaveBeenCalled();
});

it('requires an eligible same-tenant platform user before upserting a linked staff profile', async () => {
  const state = setup();
  state.isEligiblePlatformUser.mockResolvedValue(false);

  const result = await request(state.app)
    .put(`/admin/whatsapp-company-lines/staff/${staffProfileId}`)
    .send({ displayName: staffProfile.displayName, platformUserId, status: 'active', reason });

  expect(result.status).toBe(404);
  expect(state.isEligiblePlatformUser).toHaveBeenCalledWith(
    { tenantId, actorUserId },
    platformUserId,
  );
  expect(state.store.saveStaffProfile).not.toHaveBeenCalled();
  expect(state.recordMutationIntent).not.toHaveBeenCalled();
});

it('upserts a manual staff profile with server-owned provenance and audited actor fields', async () => {
  const state = setup();

  const result = await request(state.app)
    .put(`/admin/whatsapp-company-lines/staff/${staffProfileId}`)
    .send({
      displayName: staffProfile.displayName,
      platformUserId: null,
      status: 'active',
      reason,
    });

  expect(result.status).toBe(200);
  expect(state.store.saveStaffProfile).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      staffProfileId,
      platformUserId: null,
      sourceReference: expect.stringMatching(/^admin:[\da-f-]{36}$/),
      changedByUserId: actorUserId,
      reason,
    }),
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'staff.upsert',
      tenantId,
      resourceId: staffProfileId,
      reason,
    }),
  );
});

it('assigns a line only within trusted tenant scope and records the server actor and reason', async () => {
  const state = setup();

  const result = await request(state.app)
    .put(`/admin/whatsapp-company-lines/lines/${lineId}/assignment`)
    .send({ staffProfileId, reason });

  expect(result.status).toBe(200);
  expect(state.store.assignLine).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      lineId,
      assignedStaffProfileId: staffProfileId,
      changedByUserId: actorUserId,
      reason,
    }),
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'line.assign', tenantId, resourceId: lineId, reason }),
  );
});

it('unassigns through the same audited assignment ledger with a null assignee', async () => {
  const state = setup();

  const result = await request(state.app)
    .delete(`/admin/whatsapp-company-lines/lines/${lineId}/assignment`)
    .send({ reason: 'Employee handover' });

  expect(result.status).toBe(200);
  expect(state.store.assignLine).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId,
      lineId,
      assignedStaffProfileId: null,
      changedByUserId: actorUserId,
      reason: 'Employee handover',
    }),
  );
  expect(state.recordMutationIntent).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'line.unassign', reason: 'Employee handover' }),
  );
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
    assignedStaffProfileId: null,
    assignedStaffDisplayName: null,
  });

  const result = await request(state.app)
    .post(`/admin/whatsapp-company-lines/lines/${lineId}/identity/confirm`)
    .send({ providerAccountId, confirmedPhoneNumber: '+60164154938', reason });

  expect(result.status).toBe(409);
  expect(result.body.error_code).toBe('INVALID_LIFECYCLE_TRANSITION');
  expect(state.resolveIdentityConfirmation).not.toHaveBeenCalled();
});
