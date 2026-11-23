import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { OnlyOfficeHttpOptions } from './http';
import type { ServerRequest } from '~/types';
import { createOnlyOfficeRouter, resolveFilexConversationId } from './http';

const session = {
  sessionId: 'session-1',
  documentKey: 'document-1',
  userId: 'user-1',
  accessScopeId: 'user-1',
  conversationId: 'conversation-1',
  sourceFileId: 'filex-resource-1',
  sourceKind: 'filex' as const,
  filexTenantId: 'tenant-1',
  filexProjectId: '764',
  filexResourceId: 'resource-1',
  filexPath: 'Documents/checklist.xlsx',
  sourceUpdatedAt: new Date('2026-11-11T00:00:00.000Z'),
  sourceBytes: 12,
  sourceFilename: 'checklist.xlsx',
  expiresAt: new Date(Date.now() + 900_000),
  state: 'open' as const,
  leafSessionHash: 'a'.repeat(64),
};

function setup(
  overrides: {
    getActiveSession?: () => Promise<typeof session | null>;
    getSession?: () => Promise<typeof session | null>;
    nativeTenant?: string;
  } = {},
) {
  const createFilexSession = jest.fn<
    ReturnType<OnlyOfficeHttpOptions['createFilexSession']>,
    Parameters<OnlyOfficeHttpOptions['createFilexSession']>
  >(async () => session);
  const createFilexSessionReference = jest.fn(async () => ({
    sessionHash: 'a'.repeat(64),
    filexTenantId: 'tenant-1',
  }));
  const authorizeFilexRead = jest.fn(async () => undefined);
  const beginFilexSaveOperation = jest.fn(async (input) => ({
    status: 'pending' as const,
    operation: {
      operationId: input.operationId,
      userId: input.userId,
      filexProjectId: '764',
      filexResourceId: 'resource-1',
      sessionId: input.sessionId,
      resultFileId: input.resultFileId,
      destinationPath: input.destinationPath,
      sha256: input.sha256,
      bytes: input.bytes,
      status: 'pending' as const,
    },
  }));
  const getPendingFilexSaveOperation = jest.fn<
    ReturnType<OnlyOfficeHttpOptions['getPendingFilexSaveOperation']>,
    Parameters<OnlyOfficeHttpOptions['getPendingFilexSaveOperation']>
  >(async () => null);
  const acknowledgeFilexSaveOperation = jest.fn(async () => true);
  const readSource = jest.fn(async () => Buffer.from('PK\x03\x04'));
  const fetchEditedFile = jest.fn(async () => Buffer.from('PK\x03\x04'));
  const saveEditedCopy = jest.fn(async () => ({ fileId: 'file-1' }));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const serverRequest = req as ServerRequest;
    serverRequest.user = {
      id: 'user-1',
      ...(overrides.nativeTenant ? { tenantId: overrides.nativeTenant } : {}),
    } as ServerRequest['user'];
    serverRequest.config = {
      onlyOffice: {
        enabled: true,
        documentServerUrl: 'http://onlyoffice.test',
        riverChatUrl: 'http://riverchat.test',
        browserRiverChatUrl: 'http://browser.riverchat.test',
        maxFileBytes: 1024,
        sessionTtlSeconds: 900,
      },
    } as ServerRequest['config'];
    next();
  });
  app.use(
    createOnlyOfficeRouter({
      requireAuth: (_req, _res, next) => next(),
      createSession: jest.fn(async () => session),
      createFilexSession,
      createFilexSessionReference,
      authorizeFilexRead,
      getActiveSession: overrides.getActiveSession ?? jest.fn(async () => null),
      getSession: overrides.getSession ?? jest.fn(async () => null),
      getScopedSession: jest.fn(async () => null),
      hasSaveReceipt: jest.fn(async () => false),
      getSaveReceipt: jest.fn(async () => null),
      recordSaveReceipt: jest.fn(async () => true),
      beginFilexSaveOperation,
      getPendingFilexSaveOperation,
      acknowledgeFilexSaveOperation,
      getEditedCopies: jest.fn(async () => []),
      readSource,
      fetchEditedFile,
      saveEditedCopy,
      readSecret: () => 'local-onlyoffice-test-secret-with-at-least-32-bytes',
    }),
  );
  return {
    app,
    createFilexSession,
    createFilexSessionReference,
    authorizeFilexRead,
    readSource,
    fetchEditedFile,
    saveEditedCopy,
    beginFilexSaveOperation,
    getPendingFilexSaveOperation,
    acknowledgeFilexSaveOperation,
  };
}

describe('ONLYOFFICE durable FileX save operations', () => {
  it('persists the authenticated edit session scope before FileX upload', async () => {
    const { app, beginFilexSaveOperation } = setup();
    const response = await request(app)
      .post('/sessions/session-1/filex-save-operations')
      .send({
        operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
        resultFileId: 'edited-file-1',
        destinationPath: 'Documents/edited.xlsx',
        sha256: 'a'.repeat(64),
        bytes: 256,
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
      status: 'pending',
      destinationPath: 'Documents/edited.xlsx',
    });
    expect(beginFilexSaveOperation).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userId: 'user-1',
      accessScopeId: 'user-1',
      operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
      resultFileId: 'edited-file-1',
      destinationPath: 'Documents/edited.xlsx',
      sha256: 'a'.repeat(64),
      bytes: 256,
    });
  });

  it('returns a pending save operation for recovery after a page reload', async () => {
    const { app, getPendingFilexSaveOperation } = setup();
    getPendingFilexSaveOperation.mockResolvedValueOnce({
      operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
      userId: 'user-1',
      filexProjectId: '764',
      filexResourceId: 'resource-1',
      sessionId: 'session-1',
      resultFileId: 'edited-file-1',
      destinationPath: 'Documents/edited.xlsx',
      sha256: 'a'.repeat(64),
      bytes: 256,
      status: 'pending',
    });
    const response = await request(app).get('/sessions/session-1/filex-save-operations/pending');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
      sessionId: 'session-1',
      resultFileId: 'edited-file-1',
      status: 'pending',
    });
    expect(getPendingFilexSaveOperation).toHaveBeenCalledWith({
      sessionId: 'session-1',
      userId: 'user-1',
      accessScopeId: 'user-1',
    });
  });

  it('acknowledges a completed save recovered after the upload response was lost', async () => {
    const { app, acknowledgeFilexSaveOperation } = setup();
    const response = await request(app).post(
      '/sessions/session-1/filex-save-operations/c4464327-c810-4e52-a24c-bf6819e485ce/acknowledge',
    );

    expect(response.status).toBe(204);
    expect(acknowledgeFilexSaveOperation).toHaveBeenCalledWith(
      { sessionId: 'session-1', userId: 'user-1', accessScopeId: 'user-1' },
      'c4464327-c810-4e52-a24c-bf6819e485ce',
    );
  });

  it('does not report an unacknowledged save as acknowledged when the operation conflicts', async () => {
    const { app, acknowledgeFilexSaveOperation } = setup();
    acknowledgeFilexSaveOperation.mockResolvedValueOnce(false);
    const response = await request(app).post(
      '/sessions/session-1/filex-save-operations/c4464327-c810-4e52-a24c-bf6819e485ce/acknowledge',
    );

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error_code: 'ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT' });
  });
});

it('serves a CSV source to Document Server with the text/csv content type', async () => {
  const csv = Buffer.from('a,b\n1,2\n');
  const { app, readSource } = setup({
    getActiveSession: async () => ({
      ...session,
      sourceFilename: 'checklist.csv',
      sourceBytes: csv.length,
    }),
  });
  readSource.mockResolvedValueOnce(csv);
  const url = '/sessions/session-1/document?key=document-1';
  const token = jwt.sign(
    { operation: 'download', payload: { url: `http://riverchat.test${url}` } },
    'local-onlyoffice-test-secret-with-at-least-32-bytes',
    { algorithm: 'HS256', expiresIn: 300 },
  );

  const response = await request(app).get(url).set('Authorization', `Bearer ${token}`);

  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toContain('text/csv');
  expect(response.text).toBe(csv.toString('utf8'));
});

it.each([
  { encoding: 'UTF-8', csv: Buffer.from('name,count\nApples,2\n', 'utf8') },
  { encoding: 'single-byte', csv: Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x2c, 0xe9, 0x0a]) },
])('accepts a plain-text CSV callback encoded as $encoding', async ({ encoding, csv }) => {
  const { app, fetchEditedFile, saveEditedCopy } = setup({
    getSession: async () => ({ ...session, sourceFilename: 'checklist.csv', mode: 'edit' }),
  });
  fetchEditedFile.mockResolvedValueOnce(csv);
  const claims = {
    key: session.documentKey,
    status: 2,
    url: `http://onlyoffice.test/result-${encoding}.csv`,
  };
  const token = jwt.sign(claims, 'local-onlyoffice-test-secret-with-at-least-32-bytes', {
    algorithm: 'HS256',
  });

  const response = await request(app)
    .post('/sessions/session-1/callback')
    .send({ ...claims, token });

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ error: 0 });
  expect(saveEditedCopy).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ sourceFilename: 'checklist.csv' }),
    csv,
    true,
  );
});

describe('ONLYOFFICE FileX session conversation binding', () => {
  it('keeps standalone FileX sessions scoped to their project when no chat is supplied', () => {
    expect(resolveFilexConversationId(undefined, '764')).toBe('filex-764');
  });

  it('passes the active conversation ID into the authorized FileX session creator', async () => {
    const { app, createFilexSession } = setup();
    const response = await request(app).post('/sessions').send({
      sourceKind: 'filex',
      projectId: '764',
      path: 'Documents/checklist.xlsx',
      resourceId: 'resource-1',
      conversationId: 'active-conversation',
      mode: 'edit',
    });

    expect(response.status).toBe(201);
    expect(createFilexSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: '764',
        resourceId: 'resource-1',
        conversationId: 'active-conversation',
        mode: 'edit',
        userId: 'user-1',
        accessScopeId: 'user-1',
        filexTenantId: 'tenant-1',
        leafSessionHash: 'a'.repeat(64),
      }),
    );
  });

  it('defaults FileX sessions to view mode', async () => {
    const { app, createFilexSession } = setup();
    const response = await request(app).post('/sessions').send({
      sourceKind: 'filex',
      projectId: '764',
      path: 'Documents/checklist.xlsx',
      resourceId: 'resource-1',
    });

    expect(response.status).toBe(201);
    expect(createFilexSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'view' }),
    );
  });

  it('keeps FileX business tenant separate when the native user has no tenant', async () => {
    const { app, createFilexSession, createFilexSessionReference } = setup();
    const response = await request(app).post('/sessions').send({
      sourceKind: 'filex',
      projectId: '764',
      path: 'Documents/checklist.xlsx',
      resourceId: 'resource-1',
    });

    expect(response.status).toBe(201);
    expect(createFilexSessionReference).toHaveBeenCalledWith(expect.anything(), {
      projectId: '764',
      userId: 'user-1',
      mode: 'view',
    });
    expect(createFilexSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ filexTenantId: 'tenant-1', accessScopeId: 'user-1' }),
    );
    expect(createFilexSession.mock.calls[0][1]).not.toHaveProperty('tenantId');
  });

  it('rejects an overlong conversation ID before creating a FileX session', async () => {
    const { app, createFilexSession } = setup();
    const response = await request(app)
      .post('/sessions')
      .send({
        sourceKind: 'filex',
        projectId: '764',
        path: 'Documents/checklist.xlsx',
        resourceId: 'resource-1',
        conversationId: 'c'.repeat(257),
      });

    expect(response.status).toBe(400);
    expect(createFilexSession).not.toHaveBeenCalled();
  });

  it('blocks Document Server reads when the bound LEAF session is revoked', async () => {
    const { app, authorizeFilexRead, readSource } = setup({
      getActiveSession: async () => session,
    });
    authorizeFilexRead.mockRejectedValueOnce(new Error('SESSION_INVALID'));
    const url = '/sessions/session-1/document?key=document-1';
    const secret = 'local-onlyoffice-test-secret-with-at-least-32-bytes';
    const token = jwt.sign(
      { operation: 'download', payload: { url: `http://riverchat.test${url}` } },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );

    const response = await request(app).get(url).set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error_code: 'ONLYOFFICE_SOURCE_ACCESS_DENIED' });
    expect(readSource).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'rechecks the bound Leaf session before saving a FileX edit (allowed: %s)',
    async (allowed) => {
      const { app, authorizeFilexRead, fetchEditedFile, saveEditedCopy } = setup({
        getSession: async () => ({ ...session, mode: 'edit' }),
      });
      if (!allowed) authorizeFilexRead.mockRejectedValueOnce(new Error('SESSION_INVALID'));
      const claims = {
        key: session.documentKey,
        status: 2,
        url: 'http://onlyoffice.test/result.xlsx',
      };
      const token = jwt.sign(claims, 'local-onlyoffice-test-secret-with-at-least-32-bytes', {
        algorithm: 'HS256',
      });
      const response = await request(app)
        .post('/sessions/session-1/callback')
        .send({ ...claims, token });

      expect(authorizeFilexRead).toHaveBeenCalledWith(expect.anything(), {
        userId: session.userId,
        projectId: session.filexProjectId,
        sessionHash: session.leafSessionHash,
        filexTenantId: session.filexTenantId,
        mode: 'edit',
      });
      expect(response.status).toBe(allowed ? 200 : 403);
      expect(response.body).toEqual(
        allowed ? { error: 0 } : { error_code: 'ONLYOFFICE_SOURCE_ACCESS_DENIED' },
      );
      expect(fetchEditedFile).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(saveEditedCopy).toHaveBeenCalledTimes(allowed ? 1 : 0);
    },
  );
});
