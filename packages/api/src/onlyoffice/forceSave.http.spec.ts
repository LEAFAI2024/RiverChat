import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { OnlyOfficeHttpOptions } from './http';
import type { ServerRequest } from '~/types';
import { forceSaveReceiptId } from './forceSaveReceipt';
import { createOnlyOfficeRouter } from './http';

const secret = 'local-onlyoffice-test-secret-with-at-least-32-bytes';
const session = {
  sessionId: 'session-1',
  documentKey: 'document-1',
  userId: 'user-1',
  accessScopeId: 'user-1',
  conversationId: 'conversation-1',
  sourceFileId: 'file-1',
  sourceUpdatedAt: new Date(),
  sourceBytes: 4,
  sourceFilename: 'document.docx',
  mode: 'edit' as const,
  expiresAt: new Date(Date.now() + 60000),
  state: 'open' as const,
};

function setup(
  receipt: OnlyOfficeHttpOptions['hasSaveReceipt'],
  record: OnlyOfficeHttpOptions['recordSaveReceipt'] = jest.fn(async () => true),
  getReceipt: OnlyOfficeHttpOptions['getSaveReceipt'] = async (scope, receiptId) =>
    (await receipt(scope, receiptId)) ? { receiptId, resultFileId: 'result-file-1' } : null,
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const r = req as ServerRequest;
    r.user = { id: 'user-1' } as ServerRequest['user'];
    r.config = {
      onlyOffice: {
        enabled: true,
        documentServerUrl: 'http://docs.test',
        riverChatUrl: 'http://app.test',
        maxFileBytes: 1024,
        sessionTtlSeconds: 900,
      },
    } as ServerRequest['config'];
    next();
  });
  app.use(
    createOnlyOfficeRouter({
      ...{
        createFilexSession: jest.fn(async () => session),
        createFilexSessionReference: jest.fn(async () => ({
          sessionHash: 'test',
          filexTenantId: 'tenant-1',
        })),
        authorizeFilexRead: jest.fn(async () => undefined),
      },
      requireAuth: (_req, _res, next) => next(),
      createSession: jest.fn(async () => session),
      getActiveSession: jest.fn(async () => null),
      getSession: jest.fn(async () => session),
      getScopedSession: jest.fn(async () => session),
      acknowledgeFilexSaveOperation: jest.fn(async () => true),
      hasSaveReceipt: receipt,
      getSaveReceipt: getReceipt,
      recordSaveReceipt: record,
      beginFilexSaveOperation: jest.fn(async (input) => ({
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
      })),
      getPendingFilexSaveOperation: jest.fn(async () => null),
      getEditedCopies: jest.fn(async () => []),
      readSource: jest.fn(async () => Buffer.alloc(0)),
      fetchEditedFile: jest.fn(async () => Buffer.from('PK\x03\x04')),
      saveEditedCopy: jest.fn(async () => ({ fileId: 'file-1' })),
      readSecret: () => secret,
    }),
  );
  return app;
}

afterEach(() => jest.restoreAllMocks());

it('only confirms saving after the matching signed request receipt is present', async () => {
  const receipt = jest.fn(async () => true);
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue({ ok: true, json: async () => ({ error: 0 }) } as Response);
  const response = await request(setup(receipt)).post('/sessions/session-1/force-save');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ saved: true, resultFileId: 'result-file-1' });
  const init = fetchMock.mock.calls[0][1];
  const body = JSON.parse(String(init?.body));
  expect(jwt.verify(body.token, secret)).toMatchObject({
    c: 'forcesave',
    key: session.documentKey,
    userdata: body.userdata,
  });
  expect(receipt).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: session.sessionId }),
    forceSaveReceiptId(body.userdata, session.documentKey),
  );
});

it('records the matching receipt only after a signed callback saves the edited content', async () => {
  const receipts = new Map<string, string>();
  const receipt = jest.fn(async (_scope, id) => receipts.has(id));
  const record = jest.fn(async (entry) => {
    receipts.set(entry.receiptId, entry.resultFileId);
    return true;
  });
  const getReceipt = jest.fn(async (_scope, id) => {
    const resultFileId = receipts.get(id);
    return resultFileId ? { receiptId: id, resultFileId } : null;
  });
  const app = setup(receipt, record, getReceipt);
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const command = JSON.parse(String(init?.body));
    const claims = {
      key: session.documentKey,
      status: 6,
      url: 'http://docs.test/result.docx',
      userdata: command.userdata,
    };
    const callback = await request(app)
      .post('/sessions/session-1/callback')
      .send({ ...claims, token: jwt.sign(claims, secret, { algorithm: 'HS256' }) });
    expect(callback.status).toBe(200);
    return { ok: true, json: async () => ({ error: 0 }) } as Response;
  });
  const response = await request(app).post('/sessions/session-1/force-save');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ saved: true, resultFileId: 'file-1' });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ resultFileId: 'file-1', complete: false }),
  );
});

it('does not report success when Document Server reports no changes', async () => {
  const receipt = jest.fn(async () => false);
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue({ ok: true, json: async () => ({ error: 4 }) } as Response);
  const response = await request(setup(receipt)).post('/sessions/session-1/force-save');
  expect(response.status).toBe(503);
  expect(response.body).not.toHaveProperty('saved', true);
  expect(receipt).not.toHaveBeenCalled();
});
