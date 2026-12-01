import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  WhatsAppAccessStore,
  WhatsAppCompanyPolicyStore,
  WhatsAppEnrollmentStore,
  WhatsAppRegistryStore,
} from '@librechat/data-schemas';
import type { PoolClient } from 'pg';
import type {
  WhatsAppCompanyLineDataScope,
  WhatsAppCompanyLineDataStore,
} from '../whatsapp-company-lines/line-data';
import type { WhatsAppCompanyLineSummary } from '../whatsapp-company-lines/store';
import type { WhatsAppCompanyLineStore } from '../whatsapp-company-lines/store';
import type { WhatsAppBinding } from './types';
import {
  authorizeWhatsAppBackground,
  authorizeWhatsAppCompanyLineBackground,
  captureWhatsAppRuntimeSource,
  createWhatsAppRuntime,
} from './runtime';
import { WhatsAppCompanyLineDataStore as CompanyLineDataStore } from '../whatsapp-company-lines/line-data';
import { WhatsAppCompanyLineStore as CompanyLineStore } from '../whatsapp-company-lines/store';
import * as whatsappSchema from '../whatsapp-company-lines/postgres';
import { WhatsAppSummaryWorker } from './summaryWorker';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';
import { WhatsAppConnections } from './connection';
import { captureWhatsAppSource } from './capture';
import { WhatsAppSummaryStore } from './summary';
import { WhatsAppUploads } from './uploads';
import { WhatsAppMedia } from './media';
import { WhatsAppStore } from './store';

jest.mock('./capture', () => ({ captureWhatsAppSource: jest.fn() }));

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

describe('company Number pairing requires its assigned User and policy access', () => {
  const tenantId = randomUUID();
  const riverUserId = randomUUID();
  const lineId = randomUUID();
  const accountId = randomUUID();
  const enrollment = {
    tenantId,
    lineId,
    generation: 1,
    accountId,
    expectedPhoneNumber: '+60164154938',
    enrolledByUserId: 'administrator',
    auditId: randomUUID(),
    lifecycle: 'pending_verification' as const,
  };
  const assignedLine: WhatsAppCompanyLineSummary = {
    line: {
      tenantId,
      lineId,
      identityGeneration: 1,
      lifecycle: 'pending_verification',
    },
    createdByUserId: 'administrator',
    createdAt: '2026-10-20T00:00:00.000Z',
  };

  afterEach(() => jest.restoreAllMocks());

  test('setup requires a direct User assignment, Project membership, pairing role, and receiving policy', async () => {
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    let roleCanPair = true;
    const listAssignedLines = jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedLines')
      .mockResolvedValue([assignedLine]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedRegistrationLines')
      .mockResolvedValue([assignedLine]);
    jest.spyOn(WhatsAppEnrollmentStore.prototype, 'list').mockResolvedValue([enrollment]);
    jest
      .spyOn(WhatsAppRegistryStore.prototype, 'listConnectionAccess')
      .mockResolvedValue([{ lineId, numberType: 'company', holderUserId: riverUserId }]);
    const companyPolicy = jest
      .spyOn(WhatsAppCompanyPolicyStore.prototype, 'get')
      .mockResolvedValue({
        receivingEnabled: true,
        dailySummaryEnabled: false,
        timeZone: 'Asia/Kuala_Lumpur',
        revision: 1,
      });
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      canPairCompanyUser: async () => roleCanPair,
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const app = express().use(runtime.router);

    try {
      const allowed = await request(app).get('/setup').expect(200);
      expect(allowed.body.lines).toEqual([
        expect.objectContaining({ lineId, accountId, numberType: 'company', canPair: true }),
      ]);
      expect(listAssignedLines).toHaveBeenCalledWith(tenantId, riverUserId);

      roleCanPair = false;
      const deniedByRole = await request(app).get('/setup').expect(200);
      expect(deniedByRole.body.lines).toEqual([
        expect.objectContaining({ lineId, accountId, canPair: false }),
      ]);

      roleCanPair = true;
      listAssignedLines.mockResolvedValue([]);
      const deniedByProject = await request(app).get('/setup').expect(200);
      expect(deniedByProject.body.lines).toEqual([]);

      listAssignedLines.mockResolvedValue([assignedLine]);
      companyPolicy.mockResolvedValue({
        receivingEnabled: false,
        dailySummaryEnabled: false,
        timeZone: 'Asia/Kuala_Lumpur',
        revision: 2,
      });
      const deniedByPolicy = await request(app).get('/setup').expect(200);
      expect(deniedByPolicy.body.lines).toEqual([
        expect.objectContaining({ lineId, accountId, canPair: false }),
      ]);
    } finally {
      await pool.end();
    }
  });

  test('private setup is scoped to its current holder and does not require company policy or Project membership', async () => {
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    let roleCanPair = true;
    jest.spyOn(CompanyLineStore.prototype, 'listAssignedLines').mockResolvedValue([]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedRegistrationLines')
      .mockResolvedValue([assignedLine]);
    jest.spyOn(WhatsAppEnrollmentStore.prototype, 'list').mockResolvedValue([enrollment]);
    jest
      .spyOn(WhatsAppRegistryStore.prototype, 'listConnectionAccess')
      .mockResolvedValue([{ lineId, numberType: 'private', holderUserId: riverUserId }]);
    const policy = jest.spyOn(WhatsAppCompanyPolicyStore.prototype, 'get');
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      canPairCompanyUser: async () => roleCanPair,
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const app = express().use(runtime.router);

    try {
      const allowed = await request(app).get('/setup').expect(200);
      expect(allowed.body.lines).toEqual([
        expect.objectContaining({
          lineId,
          accountId,
          numberType: 'private',
          canPair: true,
          policy: null,
        }),
      ]);
      expect(policy).not.toHaveBeenCalled();
      roleCanPair = false;
      const deniedByRole = await request(app).get('/setup').expect(200);
      expect(deniedByRole.body.lines).toEqual([
        expect.objectContaining({ lineId, accountId, numberType: 'private', canPair: false }),
      ]);
    } finally {
      await pool.end();
    }
  });
});

describe('company account assignment visibility', () => {
  const tenantId = randomUUID();
  const riverUserId = randomUUID();
  const assignedLineId = randomUUID();
  const unassignedLineId = randomUUID();
  const assignedAccountId = randomUUID();
  const unassignedAccountId = randomUUID();

  const line = (
    lineId: string,
    accountId: string,
    phoneNumber: string,
  ): WhatsAppCompanyLineSummary => ({
    line: {
      tenantId,
      lineId,
      identityGeneration: 1,
      lifecycle: 'active',
      phoneIdentity: {
        e164PhoneNumber: phoneNumber,
        evidence: {
          verificationStatus: 'verified',
          tenantId,
          lineId,
          identityGeneration: 1,
          providerAccountReference: accountId,
          observedPhoneNumber: phoneNumber,
          observedAt: '2026-10-20T00:00:00.000Z',
          sourceKind: 'test-provider',
          sourceReference: accountId,
          verifiedAt: '2026-10-20T00:00:00.000Z',
          verifiedByUserId: riverUserId,
          verificationReference: accountId,
        },
      },
    },
    createdByUserId: riverUserId,
    createdAt: '2026-10-20T00:00:00.000Z',
  });

  afterEach(() => jest.restoreAllMocks());

  test('marks only the verified private number assigned to the authenticated holder', async () => {
    const assigned = line(assignedLineId, assignedAccountId, '+12025550121');
    const binding = {
      tenantId,
      riverUserId,
      accountId: assignedAccountId,
      label: 'Private WhatsApp',
      storePath: join(tmpdir(), assignedAccountId),
      timeZone: 'UTC',
    };
    jest.spyOn(WhatsAppAccessStore.prototype, 'projectMemberLineIds').mockResolvedValue([]);
    jest.spyOn(CompanyLineStore.prototype, 'listAssignedLines').mockResolvedValue([]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedRegistrationLines')
      .mockResolvedValue([assigned]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listRegisteredProviderAccountReferences')
      .mockResolvedValue([assignedAccountId]);
    const access = jest
      .spyOn(WhatsAppRegistryStore.prototype, 'listConnectionAccess')
      .mockResolvedValue([
        { lineId: assignedLineId, numberType: 'private', holderUserId: riverUserId },
      ]);
    jest.spyOn(WhatsAppEnrollmentStore.prototype, 'byAccount').mockResolvedValue({
      tenantId,
      lineId: assignedLineId,
      generation: 1,
      accountId: assignedAccountId,
      expectedPhoneNumber: '+12025550121',
      enrolledByUserId: riverUserId,
      auditId: randomUUID(),
      lifecycle: 'active',
    });
    const connectionAccess = jest
      .spyOn(WhatsAppRegistryStore.prototype, 'getConnectionAccess')
      .mockResolvedValue({
        numberType: 'private',
        holderUserId: riverUserId,
      });
    jest.spyOn(WhatsAppStore.prototype, 'ensureAccount').mockResolvedValue(undefined);
    jest.spyOn(WhatsAppStore.prototype, 'accounts').mockResolvedValue([
      {
        id: assignedAccountId,
        label: binding.label,
        kind: 'personal',
        revision: 1,
        settings: {
          mode: 'off',
          dailySummaryEnabled: false,
          voiceTranscriptionEnabled: false,
          summaryTime: '22:00',
          timeZone: 'UTC',
        },
      },
    ]);
    const messages = jest
      .spyOn(WhatsAppStore.prototype, 'messages')
      .mockResolvedValue({ items: [{ id: 'synthetic-message' }], nextCursor: null } as never);
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    jest.spyOn(pool, 'connect').mockResolvedValue({ release: jest.fn() } as never);
    const runtime = createWhatsAppRuntime({
      pool,
      env: { LEAF_WHATSAPP_BINDINGS: JSON.stringify([binding]) },
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const app = express().use(runtime.router);
    try {
      const assignedResult = await request(app).get('/accounts').expect(200);
      expect(assignedResult.body.accounts).toEqual([
        expect.objectContaining({
          id: assignedAccountId,
          kind: 'personal',
          assignedToCurrentUser: true,
        }),
      ]);
      const chatId = '12025550123@s.whatsapp.net';
      await expect(
        runtime.readPrivateAssistantMessages(
          { tenantId, riverUserId },
          assignedAccountId,
          chatId,
          {},
        ),
      ).resolves.toMatchObject({ accountId: assignedAccountId, chatId });
      expect(messages).toHaveBeenCalledWith(
        { tenantId, riverUserId },
        assignedAccountId,
        chatId,
        undefined,
        {},
        expect.objectContaining({ privateLine: true }),
      );
      access.mockResolvedValue([
        { lineId: assignedLineId, numberType: 'private', holderUserId: randomUUID() },
      ]);
      connectionAccess.mockResolvedValue({
        numberType: 'private',
        holderUserId: randomUUID(),
      });
      const unassignedResult = await request(app).get('/accounts').expect(200);
      expect(unassignedResult.body.accounts).toEqual([]);
      await expect(
        runtime.readPrivateAssistantMessages(
          { tenantId, riverUserId },
          assignedAccountId,
          chatId,
          {},
        ),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
      expect(messages).toHaveBeenCalledTimes(1);
    } finally {
      await pool.end();
    }
  });

  test('admin sees unassigned lines without claiming them as staff assignments', async () => {
    const assigned = line(assignedLineId, assignedAccountId, '+12025550121');
    const unassigned = line(unassignedLineId, unassignedAccountId, '+12025550122');
    const listLines = jest
      .spyOn(CompanyLineStore.prototype, 'listLines')
      .mockResolvedValue([assigned, unassigned]);
    const listLinesByIds = jest
      .spyOn(CompanyLineStore.prototype, 'listLinesByIds')
      .mockResolvedValue([assigned]);
    const listAssignedLines = jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedLines')
      .mockResolvedValue([assigned]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedRegistrationLines')
      .mockResolvedValue([assigned]);
    jest
      .spyOn(WhatsAppRegistryStore.prototype, 'listConnectionAccess')
      .mockImplementation(async (_tenantId, lineIds) =>
        lineIds.map((id) => ({
          lineId: id,
          numberType: 'company',
          holderUserId: id === assignedLineId ? riverUserId : null,
        })),
      );
    jest
      .spyOn(WhatsAppAccessStore.prototype, 'projectMemberLineIds')
      .mockResolvedValue([assignedLineId]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listRegisteredProviderAccountReferences')
      .mockResolvedValue([assignedAccountId, unassignedAccountId]);
    jest.spyOn(WhatsAppCompanyPolicyStore.prototype, 'get').mockResolvedValue({
      receivingEnabled: true,
      dailySummaryEnabled: false,
      timeZone: 'UTC',
      revision: 1,
    });
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    let adminRead = true;
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      authorizeCompanyAdminRead: async () => adminRead,
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const app = express().use(runtime.router);

    try {
      const admin = await request(app).get('/accounts').expect(200);
      expect(admin.body.accounts).toEqual([
        expect.objectContaining({
          id: assignedAccountId,
          kind: 'company',
          phoneNumber: '+12025550121',
          assignedToCurrentUser: true,
        }),
        expect.objectContaining({
          id: unassignedAccountId,
          kind: 'company',
          phoneNumber: '+12025550122',
          assignedToCurrentUser: false,
        }),
      ]);
      expect(listLines).toHaveBeenCalledWith(tenantId, undefined);
      expect(listAssignedLines).toHaveBeenCalledWith(tenantId, riverUserId);

      adminRead = false;
      const staff = await request(app).get('/accounts').expect(200);
      expect(staff.body.accounts).toEqual([
        expect.objectContaining({ id: assignedAccountId, assignedToCurrentUser: true }),
      ]);
      expect(listLines).toHaveBeenCalledTimes(1);
      expect(listLinesByIds).toHaveBeenCalledWith(tenantId, [assignedLineId], undefined);
      jest.mocked(WhatsAppCompanyPolicyStore.prototype.get).mockResolvedValue(null);
      const missingPolicy = await request(app).get('/accounts').expect(409);
      expect(missingPolicy.body).toMatchObject({
        success: false,
        error_code: 'WHATSAPP_COMPANY_POLICY_REQUIRED',
        write_allowed: false,
      });
      expect(missingPolicy.body.accounts).toBeUndefined();
    } finally {
      await pool.end();
    }
  });

  test('company sync rechecks assignment, Project, identity and policy without personal capture', async () => {
    const assigned = line(assignedLineId, assignedAccountId, '+12025550121');
    const assignedLines = jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedLines')
      .mockResolvedValue([assigned]);
    jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedRegistrationLines')
      .mockResolvedValue([assigned]);
    jest
      .spyOn(WhatsAppRegistryStore.prototype, 'listConnectionAccess')
      .mockResolvedValue([
        { lineId: assignedLineId, numberType: 'company', holderUserId: riverUserId },
      ]);
    const projects = jest
      .spyOn(WhatsAppAccessStore.prototype, 'projectMemberLineIds')
      .mockResolvedValue([assignedLineId]);
    jest.spyOn(CompanyLineStore.prototype, 'listLinesByIds').mockResolvedValue([assigned]);
    jest
      .spyOn(CompanyLineStore.prototype, 'isCompanyProviderAccountReference')
      .mockResolvedValue(true);
    jest.spyOn(WhatsAppEnrollmentStore.prototype, 'byAccount').mockResolvedValue(null);
    const policy = jest.spyOn(WhatsAppCompanyPolicyStore.prototype, 'get').mockResolvedValue({
      receivingEnabled: true,
      dailySummaryEnabled: false,
      timeZone: 'UTC',
      revision: 1,
    });
    const activeScope = {
      tenantId,
      lineId: assignedLineId,
      identityGeneration: 1,
      providerAccountReference: assignedAccountId,
    };
    jest
      .spyOn(CompanyLineStore.prototype, 'resolveActiveProviderAccount')
      .mockResolvedValue(activeScope);
    const client = { release: jest.fn() } as unknown as PoolClient;
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const binding: WhatsAppBinding = {
      tenantId,
      riverUserId,
      accountId: assignedAccountId,
      label: 'Synthetic assigned account',
      storePath: join(tmpdir(), 'synthetic-source'),
      timeZone: 'UTC',
    };
    const receipt = {
      captured: 1,
      reconciled: 0,
      sourceCursor: 7,
      source: 'local_wacli_store' as const,
    };
    const capture = jest.mocked(captureWhatsAppSource).mockResolvedValue(receipt);
    capture.mockClear();
    const ensureClaimedSource = jest
      .spyOn(WhatsAppStore.prototype, 'ensureClaimedSource')
      .mockResolvedValue(undefined);
    const runtime = createWhatsAppRuntime({
      pool,
      env: { LEAF_WHATSAPP_BINDINGS: JSON.stringify([binding]) },
      publicOrigin: 'http://localhost',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const app = express().use(express.json(), runtime.router);
    try {
      const response = await request(app)
        .post(`/accounts/${assignedAccountId}/sync`)
        .set('origin', 'http://localhost')
        .send({})
        .expect(200);
      expect(response.body).toEqual(receipt);
      expect(ensureClaimedSource).toHaveBeenCalledWith(
        expect.objectContaining(binding),
        expect.any(Function),
      );
      const options = capture.mock.calls[0]?.[0];
      if (!options) throw new Error('COMPANY_CAPTURE_OPTIONS_MISSING');
      expect(options).not.toHaveProperty('store');
      await options.authorize(client);
      assignedLines.mockResolvedValue([]);
      await expect(options.authorize(client)).rejects.toMatchObject({
        code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      assignedLines.mockResolvedValue([assigned]);
      projects.mockResolvedValue([]);
      await expect(options.authorize(client)).rejects.toMatchObject({
        code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      projects.mockResolvedValue([assignedLineId]);
      assignedLines.mockResolvedValue([
        { ...assigned, line: { ...assigned.line, identityGeneration: 2 } },
      ]);
      await expect(options.authorize(client)).rejects.toMatchObject({
        code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      assignedLines.mockResolvedValue([assigned]);
      policy.mockResolvedValue({
        receivingEnabled: false,
        dailySummaryEnabled: false,
        timeZone: 'UTC',
        revision: 2,
      });
      await expect(options.authorize(client)).rejects.toMatchObject({
        code: 'WHATSAPP_COMPANY_RECEIVING_DISABLED',
      });
    } finally {
      await pool.end();
    }
  });
});

describe('company media read scope', () => {
  afterEach(() => jest.restoreAllMocks());

  test('project reader can fetch a company attachment without being its assigned holder', async () => {
    const tenantId = randomUUID();
    const readerId = randomUUID();
    const storageOwnerId = randomUUID();
    const lineId = randomUUID();
    const accountId = randomUUID();
    const storePath = await mkdtemp(join(tmpdir(), 'whatsapp-company-media-runtime-'));
    await writeFile(join(storePath, 'wacli.db'), Buffer.alloc(0));
    const owner = { tenantId, riverUserId: readerId };
    const binding: WhatsAppBinding = {
      tenantId,
      riverUserId: storageOwnerId,
      accountId,
      label: 'Company line',
      timeZone: 'UTC',
      storePath,
      companyLine: true,
    };
    const canonicalSource = canonicalWhatsAppSource(binding);
    const line: WhatsAppCompanyLineSummary = {
      line: {
        tenantId,
        lineId,
        identityGeneration: 3,
        lifecycle: 'active',
        phoneIdentity: {
          e164PhoneNumber: '+12025550123',
          evidence: {
            verificationStatus: 'verified',
            tenantId,
            lineId,
            identityGeneration: 3,
            providerAccountReference: accountId,
            observedPhoneNumber: '+12025550123',
            observedAt: '2026-10-20T00:00:00.000Z',
            sourceKind: 'test-provider',
            sourceReference: accountId,
            verifiedAt: '2026-10-20T00:00:00.000Z',
            verifiedByUserId: readerId,
            verificationReference: accountId,
          },
        },
      },
      createdByUserId: readerId,
      createdAt: '2026-10-20T00:00:00.000Z',
    };
    const client = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM leaf_whatsapp.accounts'))
          return {
            rows: [{ source_account_ref: storePath, canonical_source_ref: canonicalSource }],
            rowCount: 1,
          };
        if (sql.includes('FROM leaf_whatsapp_company.chats c'))
          return { rows: [{ sender_id: 'message-sender' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    };
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100, max: 2 });
    const listLinesByIds = jest
      .spyOn(CompanyLineStore.prototype, 'listLinesByIds')
      .mockResolvedValue([line]);
    const projectMemberLines = jest
      .spyOn(WhatsAppAccessStore.prototype, 'projectMemberLineIds')
      .mockResolvedValue([lineId]);
    const directAssignments = jest
      .spyOn(CompanyLineStore.prototype, 'listDirectAssignedLines')
      .mockResolvedValue([]);
    const failureCodes: string[] = [];
    let retrievalStatus = 'not-called';
    jest
      .spyOn(CompanyLineStore.prototype, 'isCompanyProviderAccountReference')
      .mockResolvedValue(true);
    jest.spyOn(WhatsAppConnections.prototype, 'resolveBindings').mockResolvedValue([binding]);
    jest
      .spyOn(WhatsAppMedia.prototype, 'retrieve')
      .mockImplementation(async (_binding, _key, authorize) => {
        retrievalStatus = 'started';
        try {
          await authorize(client as unknown as PoolClient);
          retrievalStatus = 'authorized';
          return { bytes: Buffer.from('verified-media'), mime: 'image/jpeg' };
        } catch (error) {
          retrievalStatus = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          client.release();
        }
      });
    let runtime: ReturnType<typeof createWhatsAppRuntime> | undefined;
    try {
      runtime = createWhatsAppRuntime({
        pool,
        env: {
          LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
          LEAF_WHATSAPP_MAX_RECEIVERS: '1',
          LEAF_WHATSAPP_STORE_ROOT: join(tmpdir(), 'whatsapp-store'),
          LEAF_WHATSAPP_UPLOAD_ROOT: join(tmpdir(), 'whatsapp-uploads'),
          LEAF_WHATSAPP_EXECUTABLE_PATH: join(tmpdir(), 'wacli.exe'),
          LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
        },
        detectUploadType: async () => ({ mime: 'image/jpeg' }),
        publicOrigin: 'http://localhost:33090',
        findNativeUser: async () => null,
        requireAuth: (_req, _res, next) => next(),
        context: async () => owner,
        authorizeWrite: async () => undefined,
        authorizeCompanyAdminRead: async () => false,
        reportFailure: (code) => failureCodes.push(code),
      });
      const app = express().use(runtime.router);
      const response = await request(app).get(
        `/accounts/${accountId}/chats/${encodeURIComponent('group@g.us')}/messages/${encodeURIComponent('source-message')}/media`,
      );
      expect({
        status: response.status,
        errorCode: response.body.error_code,
        failureCodes,
        retrievalStatus,
      }).toEqual({
        status: 200,
        errorCode: undefined,
        failureCodes: [],
        retrievalStatus: 'authorized',
      });
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(projectMemberLines).toHaveBeenCalledWith(tenantId, readerId, undefined);
      expect(listLinesByIds).toHaveBeenCalledWith(tenantId, [lineId], undefined);
      expect(directAssignments).not.toHaveBeenCalled();
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM leaf_whatsapp.accounts'),
        [tenantId, storageOwnerId, accountId],
      );
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM leaf_whatsapp_company.chats c'),
        [tenantId, lineId, 3, 'group@g.us', accountId, readerId, 'source-message', false, false],
      );
    } finally {
      if (runtime) await runtime.stop();
      await pool.end();
      await rm(storePath, { recursive: true, force: true });
    }
  });
});

describe('company WhatsApp assistant reads are Project and User scoped', () => {
  const tenantId = randomUUID();
  const riverUserId = randomUUID();
  const groupId = '901';
  const lineId = randomUUID();
  const accountId = randomUUID();
  const assignedLine: WhatsAppCompanyLineSummary = {
    line: {
      tenantId,
      lineId,
      identityGeneration: 1,
      lifecycle: 'active',
      phoneIdentity: {
        e164PhoneNumber: '+60164154938',
        evidence: {
          verificationStatus: 'verified',
          tenantId,
          lineId,
          identityGeneration: 1,
          providerAccountReference: accountId,
          observedPhoneNumber: '+60164154938',
          observedAt: '2026-10-20T00:00:00.000Z',
          sourceKind: 'test-provider',
          sourceReference: accountId,
          verifiedAt: '2026-10-20T00:00:00.000Z',
          verifiedByUserId: riverUserId,
          verificationReference: accountId,
        },
      },
    },
    displayName: 'Teow work number',
    createdByUserId: riverUserId,
    createdAt: '2026-10-20T00:00:00.000Z',
  };

  afterEach(() => jest.restoreAllMocks());

  test('requires exact Group mapping, direct User assignment, verified identity and receive policy', async () => {
    const groupLines = jest
      .spyOn(WhatsAppAccessStore.prototype, 'projectMemberLineIdsForGroup')
      .mockResolvedValue([lineId]);
    const assigned = jest
      .spyOn(CompanyLineStore.prototype, 'listAssignedLines')
      .mockResolvedValue([assignedLine]);
    const lines = jest
      .spyOn(CompanyLineStore.prototype, 'listLinesByIds')
      .mockResolvedValue([assignedLine]);
    jest.spyOn(WhatsAppCompanyPolicyStore.prototype, 'get').mockResolvedValue({
      receivingEnabled: true,
      dailySummaryEnabled: true,
      timeZone: 'Asia/Kuala_Lumpur',
      revision: 1,
    });
    const listChats = jest
      .spyOn(CompanyLineDataStore.prototype, 'listChats')
      .mockResolvedValue({ items: [], nextCursor: null });
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId, riverUserId }),
      authorizeWrite: async () => undefined,
      reportFailure: () => undefined,
    });
    const owner = { tenantId, riverUserId };

    try {
      await expect(runtime.readAssignedCompanyLineAccounts(owner, groupId)).resolves.toEqual([
        { id: accountId, label: 'Teow work number' },
      ]);
      await runtime.readAssignedCompanyLineChats(owner, groupId, accountId);
      expect(groupLines).toHaveBeenCalledWith(tenantId, riverUserId, groupId);
      expect(assigned).toHaveBeenCalledWith(tenantId, riverUserId);
      expect(lines).toHaveBeenCalledWith(tenantId, [lineId]);
      expect(listChats).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId, lineId, identityGeneration: 1 }),
        { platformUserId: riverUserId },
        { search: undefined, cursor: undefined },
      );

      groupLines.mockResolvedValue([]);
      await expect(
        runtime.readAssignedCompanyLineChats(owner, groupId, accountId),
      ).rejects.toMatchObject({
        code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      expect(listChats).toHaveBeenCalledTimes(1);

      groupLines.mockResolvedValue([lineId]);
      assigned.mockResolvedValue([]);
      await expect(runtime.readAssignedCompanyLineAccounts(owner, groupId)).resolves.toEqual([]);
    } finally {
      await pool.end();
    }
  });
});

describe('explicit attachment runtime configuration', () => {
  const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
  const options = {
    pool,
    env: { LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true' },
    publicOrigin: 'http://localhost:33090',
    findNativeUser: async () => null,
    requireAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next(),
    context: async () => ({ tenantId: 'configuration', riverUserId: 'configuration' }),
    authorizeWrite: async () => {
      throw new Error('UNEXPECTED_RUNTIME_WRITE');
    },
    reportFailure: () => undefined,
  };
  afterAll(() => pool.end());
  test('missing byte detector blocks configuration before any receiver is allocated', () => {
    expect(() => createWhatsAppRuntime(options)).toThrow('WHATSAPP_UPLOAD_CONFIG_INVALID');
  });
  test('missing upload root is not replaced by phone store or arbitrary working directory', () => {
    expect(() =>
      createWhatsAppRuntime({
        ...options,
        detectUploadType: async () => {
          throw new Error('UNEXPECTED_FILE_READ');
        },
      }),
    ).toThrow('MISSING_LEAF_WHATSAPP_UPLOAD_ROOT');
  });
  test.each([
    ['LEAF_WHATSAPP_VOICE_ENCODER_PATH', 'LEAF_WHATSAPP_VOICE_ENCODER_SHA256'],
    ['LEAF_WHATSAPP_VOICE_ENCODER_SHA256', 'LEAF_WHATSAPP_VOICE_ENCODER_PATH'],
  ])(
    'partial encoder configuration %s cannot allocate receivers or use PATH',
    (present, missing) => {
      expect(() =>
        createWhatsAppRuntime({
          ...options,
          env: { ...options.env, [present]: 'explicit-incomplete-pin' },
          detectUploadType: async () => {
            throw new Error('UNEXPECTED_FILE_READ');
          },
        }),
      ).toThrow(`MISSING_${missing}`);
    },
  );
});

describe('WhatsApp startup diagnostics', () => {
  test('retries a transient schema failure with a fixed diagnostic code', async () => {
    const bootstrap = jest
      .spyOn(whatsappSchema, 'bootstrapWhatsAppCompanyLineSchema')
      .mockRejectedValueOnce(new Error('private database detail'))
      .mockResolvedValue(undefined);
    const storeBootstrap = jest
      .spyOn(WhatsAppStore.prototype, 'bootstrap')
      .mockResolvedValue(undefined);
    const summaryBootstrap = jest
      .spyOn(WhatsAppSummaryStore.prototype, 'bootstrap')
      .mockResolvedValue(undefined);
    const workerStart = jest.spyOn(WhatsAppSummaryWorker.prototype, 'start').mockImplementation();
    const reportFailure = jest.fn();
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId: 'diagnostic', riverUserId: 'diagnostic' }),
      authorizeWrite: async () => undefined,
      reportFailure,
    });

    try {
      await expect(runtime.start()).resolves.toBeUndefined();
      expect(bootstrap).toHaveBeenCalledTimes(2);
      expect(reportFailure).toHaveBeenCalledWith('WHATSAPP_STARTUP_SCHEMA_FAILED');
      expect(reportFailure).not.toHaveBeenCalledWith('private database detail');
    } finally {
      bootstrap.mockRestore();
      storeBootstrap.mockRestore();
      summaryBootstrap.mockRestore();
      workerStart.mockRestore();
      await runtime.stop().catch(() => undefined);
      await pool.end();
    }
  });

  test('transient provider recovery failure does not fail local runtime startup', async () => {
    const reportFailure = jest.fn();
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    const bootstrap = jest
      .spyOn(whatsappSchema, 'bootstrapWhatsAppCompanyLineSchema')
      .mockResolvedValue(undefined);
    const storeBootstrap = jest
      .spyOn(WhatsAppStore.prototype, 'bootstrap')
      .mockResolvedValue(undefined);
    const summaryBootstrap = jest
      .spyOn(WhatsAppSummaryStore.prototype, 'bootstrap')
      .mockResolvedValue(undefined);
    const uploadBootstrap = jest
      .spyOn(WhatsAppUploads.prototype, 'bootstrap')
      .mockResolvedValue(undefined);
    const prepareConnections = jest
      .spyOn(WhatsAppConnections.prototype, 'prepareCompanyEnrollment')
      .mockResolvedValue(undefined);
    const workerStart = jest.spyOn(WhatsAppSummaryWorker.prototype, 'start').mockImplementation();
    const recover = jest
      .spyOn(WhatsAppConnections.prototype, 'recover')
      .mockRejectedValue(new FoundationError('WHATSAPP_RECOVERY_LIST_FAILED'));
    const receivingAccounts = jest
      .spyOn(WhatsAppCompanyPolicyStore.prototype, 'receivingAccounts')
      .mockResolvedValue([]);
    const runtime = createWhatsAppRuntime({
      pool,
      env: {
        LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
        LEAF_WHATSAPP_EXECUTABLE_PATH: join(tmpdir(), 'synthetic-wacli.exe'),
        LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
        LEAF_WHATSAPP_STORE_ROOT: join(tmpdir(), 'synthetic-stores'),
        LEAF_WHATSAPP_UPLOAD_ROOT: tmpdir(),
        LEAF_WHATSAPP_MAX_RECEIVERS: '1',
      },
      detectUploadType: async () => ({ mime: 'image/png' }),
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => ({ tenantId: 'startup-test', riverUserId: 'startup-test' }),
      authorizeWrite: async () => undefined,
      getRuntimeConfig: async () => ({
        config: { leafWhatsApp: { receiverStaleThresholdMs: 120_000 } },
      }),
      reportFailure,
    });

    try {
      await expect(runtime.start()).resolves.toBeUndefined();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(storeBootstrap).toHaveBeenCalledTimes(1);
      expect(summaryBootstrap).toHaveBeenCalledTimes(1);
      expect(uploadBootstrap).toHaveBeenCalledTimes(1);
      expect(prepareConnections).toHaveBeenCalledTimes(1);
      expect(workerStart).toHaveBeenCalledTimes(1);
      expect(prepareConnections.mock.invocationCallOrder[0]).toBeLessThan(
        workerStart.mock.invocationCallOrder[0],
      );
      expect(recover).toHaveBeenCalledTimes(1);
      const connectionOptions = Reflect.get(recover.mock.contexts[0], 'options') as {
        config: { receiverStaleThresholdMs: number };
      };
      expect(connectionOptions.config.receiverStaleThresholdMs).toBe(120_000);
      expect(receivingAccounts).toHaveBeenCalledTimes(1);
      expect(reportFailure).toHaveBeenCalledWith('WHATSAPP_RECOVERY_PASS_FAILED');
    } finally {
      await runtime.stop();
      await pool.end();
      bootstrap.mockRestore();
      storeBootstrap.mockRestore();
      summaryBootstrap.mockRestore();
      uploadBootstrap.mockRestore();
      prepareConnections.mockRestore();
      workerStart.mockRestore();
      recover.mockRestore();
      receivingAccounts.mockRestore();
    }
  });
});

describe('company phone receiving authorization', () => {
  const binding = {
    tenantId: 'company-phone-tenant',
    riverUserId: 'pairing-user',
    accountId: 'provider-account-uuid',
    label: 'Personal WhatsApp Live',
    storePath: join(tmpdir(), 'synthetic-wacli'),
    timeZone: 'Asia/Taipei',
  };

  function clientWith(rows: object[]) {
    const query = jest.fn(async (_sql: string, _values?: unknown[]) => ({
      rows,
      rowCount: rows.length,
    }));
    return { client: { query } as unknown as import('pg').PoolClient, query };
  }

  test('first pairing remains tied to authenticated employee until provider identity is verified', async () => {
    const { client, query } = clientWith([]);
    const initialPairing = jest.fn(async () => undefined);
    const companyPolicy = jest.fn(async () => undefined);

    await authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing, companyPolicy);

    expect(initialPairing).toHaveBeenCalledTimes(1);
    expect(companyPolicy).not.toHaveBeenCalled();
    expect(query.mock.calls[0][1]).toEqual([binding.tenantId, binding.accountId]);
  });

  test('verified company line keeps receiving authority independent of employee assignment', async () => {
    const { client } = clientWith([
      {
        line_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        generation: 1,
        lifecycle: 'active',
        verified_at: '2026-10-12T00:00:00.000Z',
        verified_by_user_id: 'admin-user',
        verification_reference: 'verified-observation',
      },
    ]);
    const initialPairing = jest.fn(async () => undefined);
    const companyPolicy = jest.fn(async () => undefined);

    await expect(
      authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing, companyPolicy),
    ).resolves.toBeUndefined();
    expect(initialPairing).not.toHaveBeenCalled();
    expect(companyPolicy).toHaveBeenCalledWith('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', client);
  });

  test('retired or ambiguous provider mappings never fall back to the original employee', async () => {
    const { client } = clientWith([
      {
        line_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        generation: 1,
        lifecycle: 'retired',
        verified_at: '2026-10-12T00:00:00.000Z',
        verified_by_user_id: 'admin-user',
        verification_reference: 'previous-phone',
      },
    ]);
    const initialPairing = jest.fn(async () => undefined);
    const companyPolicy = jest.fn(async () => undefined);

    await expect(
      authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing, companyPolicy),
    ).rejects.toMatchObject({ code: 'WHATSAPP_COMPANY_LINE_UNVERIFIED' });
    expect(initialPairing).not.toHaveBeenCalled();
    expect(companyPolicy).not.toHaveBeenCalled();
  });
});

describe('background source routing', () => {
  const binding: WhatsAppBinding = {
    tenantId: 'background-tenant',
    riverUserId: 'personal-owner',
    accountId: 'provider-account-uuid',
    label: 'WhatsApp',
    storePath: join(tmpdir(), 'synthetic-wacli'),
    timeZone: 'Asia/Taipei',
  };
  const scope: WhatsAppCompanyLineDataScope = {
    tenantId: binding.tenantId,
    lineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    identityGeneration: 1,
    providerAccountReference: binding.accountId,
  };

  function setup(
    companyAccount: boolean,
    activeScope: WhatsAppCompanyLineDataScope | null = scope,
    sourceBinding: WhatsAppBinding = binding,
  ) {
    const client = { query: jest.fn(), release: jest.fn() } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const companyLineStore = {
      isCompanyProviderAccountReference: jest.fn(async () => companyAccount),
      resolveActiveProviderAccount: jest.fn(async () => activeScope),
    } as unknown as WhatsAppCompanyLineStore;
    const companyDataStore = {
      beginSourceScan: jest.fn(),
      capture: jest.fn(),
      finishSourceScan: jest.fn(),
    } as unknown as WhatsAppCompanyLineDataStore;
    const store = {
      ensureClaimedSource: jest.fn(async () => undefined),
    } as unknown as WhatsAppStore;
    const authorize = jest.fn(async () => undefined);
    const assertPersonalSourceWritable = jest.fn(async () => undefined);
    const captureSource = jest.mocked(captureWhatsAppSource);
    captureSource.mockReset();
    captureSource.mockResolvedValue({
      captured: 0,
      reconciled: 0,
      sourceCursor: 0,
      source: 'local_wacli_store',
    });

    return {
      client,
      pool,
      companyLineStore,
      companyDataStore,
      store,
      authorize,
      assertPersonalSourceWritable,
      captureSource,
      run: (includeReplyText = false) =>
        captureWhatsAppRuntimeSource({
          pool,
          store,
          companyLineStore,
          companyDataStore,
          binding: sourceBinding,
          authorize,
          assertPersonalSourceWritable,
          includeReplyText,
        }),
    };
  }

  test('captures a personal account in the existing WhatsApp store', async () => {
    const state = setup(false);

    await state.run();

    expect(state.authorize).toHaveBeenCalledWith(state.client);
    expect(state.client.release).toHaveBeenCalledTimes(1);
    expect(state.assertPersonalSourceWritable).not.toHaveBeenCalled();
    expect(state.captureSource).toHaveBeenCalledTimes(1);
    const captureOptions = state.captureSource.mock.calls[0]?.[0];
    if (!captureOptions) throw new Error('PERSONAL_CAPTURE_OPTIONS_MISSING');
    expect(captureOptions).toMatchObject({
      pool: state.pool,
      store: state.store,
      binding,
      sourceScopeKey: JSON.stringify([binding.tenantId, binding.riverUserId, binding.accountId]),
      skipUnchanged: true,
      includeReplyText: false,
    });
    expect(captureOptions).not.toHaveProperty('captureBatch');
    expect(state.companyDataStore.beginSourceScan).not.toHaveBeenCalled();
    await captureOptions.authorize(state.client);
    expect(state.assertPersonalSourceWritable).toHaveBeenCalledWith(binding, state.client);
    await state.run(true);
    expect(state.captureSource.mock.calls[1]?.[0]).toMatchObject({ includeReplyText: true });
  });

  test('keeps verified company accounts on the identity-generation store', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'whatsapp-company-source-'));
    const sourceAccount = { ...binding, storePath: sourceRoot };
    const sourceBinding = { ...sourceAccount, companyLine: true as const };
    await writeFile(join(sourceRoot, 'wacli.db'), 'synthetic source');
    const state = setup(true, scope, sourceBinding);

    try {
      await expect(state.run(true)).resolves.toEqual({
        captured: 0,
        reconciled: 0,
        sourceCursor: 0,
        source: 'local_wacli_store',
      });

      expect(state.companyLineStore.resolveActiveProviderAccount).toHaveBeenCalledWith(
        sourceBinding.tenantId,
        sourceBinding.accountId,
      );
      expect(state.store.ensureClaimedSource).toHaveBeenCalledWith(sourceAccount, state.authorize);
      const claimOrder = jest.mocked(state.store.ensureClaimedSource).mock.invocationCallOrder[0];
      const captureOrder = state.captureSource.mock.invocationCallOrder[0];
      expect(claimOrder).toBeDefined();
      expect(captureOrder).toBeDefined();
      expect(claimOrder).toBeLessThan(captureOrder!);
      expect(state.captureSource).toHaveBeenCalledTimes(1);
      const captureOptions = state.captureSource.mock.calls[0]?.[0];
      expect(captureOptions).toMatchObject({
        pool: state.pool,
        binding: sourceBinding,
        sourceScopeKey: JSON.stringify([scope.tenantId, scope.lineId, scope.identityGeneration]),
        skipUnchanged: true,
        includeReplyText: true,
      });
      expect(captureOptions).not.toHaveProperty('store');
      expect(captureOptions?.captureBatch).toEqual(expect.any(Function));
      expect(captureOptions?.beginCaptureScan).toEqual(expect.any(Function));
      expect(captureOptions?.finishCaptureScan).toEqual(expect.any(Function));
      expect(state.assertPersonalSourceWritable).not.toHaveBeenCalled();
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
    }
  });

  test('does not start company capture when the source cannot be claimed', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'whatsapp-company-source-failure-'));
    const sourceBinding = { ...binding, storePath: sourceRoot };
    await writeFile(join(sourceRoot, 'wacli.db'), 'synthetic source');
    const state = setup(true, scope, sourceBinding);
    const failure = new Error('source claim rejected');
    jest.mocked(state.store.ensureClaimedSource).mockRejectedValueOnce(failure);

    try {
      await expect(state.run()).rejects.toBe(failure);
      expect(state.captureSource).not.toHaveBeenCalled();
      expect(state.companyDataStore.beginSourceScan).not.toHaveBeenCalled();
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
    }
  });

  test('stops personal capture if the account becomes company-managed', async () => {
    const state = setup(false);
    jest
      .mocked(state.companyLineStore.isCompanyProviderAccountReference)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await state.run();

    const captureOptions = state.captureSource.mock.calls[0]?.[0];
    if (!captureOptions) throw new Error('PERSONAL_CAPTURE_OPTIONS_MISSING');
    await expect(captureOptions.authorize(state.client)).rejects.toMatchObject({
      code: 'WHATSAPP_COMPANY_LINE_UNVERIFIED',
    });
    expect(state.assertPersonalSourceWritable).not.toHaveBeenCalled();
  });

  test('fails closed when a company mapping has no active verified identity', async () => {
    const state = setup(true, null);

    await expect(state.run()).rejects.toMatchObject({
      code: 'WHATSAPP_COMPANY_LINE_UNVERIFIED',
    });
    expect(state.captureSource).not.toHaveBeenCalled();
  });

  test('fails closed when account classification cannot be read', async () => {
    const state = setup(false);
    const failure = new Error('classification unavailable');
    jest
      .mocked(state.companyLineStore.isCompanyProviderAccountReference)
      .mockRejectedValueOnce(failure);

    await expect(state.run()).rejects.toBe(failure);
    expect(state.captureSource).not.toHaveBeenCalled();
    expect(state.client.release).toHaveBeenCalledTimes(1);
  });
});

integration('WhatsApp background ownership and configured capabilities', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const owner = { tenantId: `whatsapp-runtime-${randomUUID()}`, riverUserId: randomUUID() };
  afterAll(() => pool.end());

  test('durable receiving authority is exact native identity, not an expired login or PMS group', async () => {
    const client = await pool.connect();
    try {
      expect((await client.query('SELECT current_database() AS db')).rows[0].db).toBe(
        'leaf_foundation_test',
      );
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO leaf_foundation.identities VALUES($1,$2,$3,$4,$5,clock_timestamp())',
        [
          owner.tenantId,
          owner.riverUserId,
          'synthetic-leaf-owner',
          'test@example.invalid',
          'Synthetic',
        ],
      );
      await client.query('INSERT INTO leaf_foundation.login_bindings VALUES($1,$2,$3)', [
        owner.tenantId,
        'synthetic-leaf-owner',
        owner.riverUserId,
      ]);
      const native = async () => ({ provider: 'leaf', idOnTheSource: 'synthetic-leaf-owner' });
      await expect(authorizeWhatsAppBackground(client, owner, native)).resolves.toBeUndefined();
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => null),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => ({
          provider: 'local',
          idOnTheSource: 'synthetic-leaf-owner',
        })),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => ({
          provider: 'leaf',
          idOnTheSource: 'other-owner',
        })),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, { ...owner, tenantId: 'another-tenant' }, native),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  test('feature reads do not start a receiver and never assert archive connectivity', async () => {
    const reported: string[] = [];
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => owner,
      authorizeWrite: async () => {
        throw new Error('UNEXPECTED_FEATURE_WRITE');
      },
      reportFailure: (code) => reported.push(code),
    });
    const app = express();
    app.use(runtime.router);
    const result = await request(app).get('/features').expect(200);
    expect(result.body).toEqual({
      connections: false,
      dailySummary: true,
      manualSend: false,
      aiReplyMode: 'legacy',
    });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).not.toHaveProperty('connected');
    expect(reported).toEqual([]);
    await runtime.stop();
  });
});
