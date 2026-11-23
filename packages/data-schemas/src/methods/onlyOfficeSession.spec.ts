import mongoose from 'mongoose';
import { createHash } from 'crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createOnlyOfficeSessionModel } from '~/models/onlyOfficeSession';
import { createOnlyOfficeSessionMethods } from './onlyOfficeSession';
import { createConversationModel } from '~/models/convo';
import { createMessageModel } from '~/models/message';
import { createFileModel } from '~/models/file';

const db = mongoose;
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const conversationId = 'office-chat';
const fileId = 'sample-docx';
let methods: ReturnType<typeof createOnlyOfficeSessionMethods>;
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await db.connect(mongo.getUri());
  createConversationModel(mongoose);
  createFileModel(mongoose);
  createMessageModel(mongoose);
  createOnlyOfficeSessionModel(mongoose);
  methods = createOnlyOfficeSessionMethods(mongoose);
});

beforeEach(async () => {
  await Promise.all([
    mongoose.models.Conversation.deleteMany({}),
    mongoose.models.File.deleteMany({}),
    mongoose.models.OnlyOfficeSession.deleteMany({}),
  ]);
  await mongoose.models.Conversation.collection.insertOne({
    conversationId,
    user: userId,
    files: [fileId],
  });
  await mongoose.models.File.create({
    user: userId,
    file_id: fileId,
    filename: 'sample.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    context: 'message_attachment',
    filepath: `/uploads/${userId}/sample.docx`,
    bytes: 1024,
    updatedAt: new Date('2026-11-10T00:00:00.000Z'),
  });
});

afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});

const input = {
  userId,
  accessScopeId: 'scope-1',
  conversationId,
  sourceFileId: fileId,
  ttlSeconds: 600,
  maxFileBytes: 10_000,
};

it('opens an owned chat attachment when its file record has no conversationId', async () => {
  const session = await methods.createOnlyOfficeSession(input);

  expect(session).toMatchObject({
    userId,
    conversationId,
    sourceFileId: fileId,
    sourceFilename: 'sample.docx',
    state: 'open',
  });
  await expect(
    methods.getActiveOnlyOfficeSession({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({ sessionId: session.sessionId });
});

it('rejects attachments absent from the owned conversation or bound to another conversation', async () => {
  await mongoose.models.Conversation.updateOne({ conversationId }, { $set: { files: [] } });
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );

  await mongoose.models.Conversation.updateOne({ conversationId }, { $set: { files: [fileId] } });
  await mongoose.models.File.updateOne(
    { file_id: fileId },
    { $set: { conversationId: 'different-chat' } },
  );
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );
});

it('rejects another user even when the file id is present in their conversation', async () => {
  await mongoose.models.Conversation.updateOne(
    { conversationId },
    { $set: { user: 'bbbbbbbbbbbbbbbbbbbbbbbb' } },
  );
  await expect(methods.createOnlyOfficeSession(input)).rejects.toThrow(
    'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
  );
});

it('returns the result file bound to the exact save receipt', async () => {
  const session = await methods.createOnlyOfficeSession(input);
  await expect(
    methods.recordOnlyOfficeSaveReceipt({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
      receiptId: 'receipt-first',
      resultFileId: 'file-first',
    }),
  ).resolves.toBe(true);
  await expect(
    methods.recordOnlyOfficeSaveReceipt({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
      receiptId: 'receipt-second',
      resultFileId: 'file-second',
    }),
  ).resolves.toBe(true);
  await expect(
    methods.recordOnlyOfficeSaveReceipt({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
      receiptId: 'receipt-first',
      resultFileId: 'file-second',
    }),
  ).resolves.toBe(false);

  await expect(
    methods.getOnlyOfficeSaveReceipt(
      { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
      'receipt-first',
    ),
  ).resolves.toEqual({ receiptId: 'receipt-first', resultFileId: 'file-first' });
  await expect(
    methods.getOnlyOfficeSaveReceipt(
      { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
      'receipt-second',
    ),
  ).resolves.toEqual({ receiptId: 'receipt-second', resultFileId: 'file-second' });
});

it('creates a view-mode FileX session by default and preserves the authorized resource revision', async () => {
  const content = Buffer.from('verified FileX workbook bytes');
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: createHash('sha256').update('verified-leaf-session').digest('hex'),
    sourceFilename: 'report.xlsx',
    sourceBytes: content.length,
    sourceSha256: createHash('sha256').update(content).digest('hex'),
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });

  expect(session).toMatchObject({
    sourceKind: 'filex',
    filexTenantId: 'leaf-tenant',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: createHash('sha256').update('verified-leaf-session').digest('hex'),
    sourceSha256: createHash('sha256').update(content).digest('hex'),
    sourceBytes: content.length,
    mode: 'view',
  });
  await expect(
    methods.getActiveOnlyOfficeSession({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({ sessionId: session.sessionId, mode: 'view' });
});

it('creates an edit-mode FileX session only when edit mode is explicitly requested', async () => {
  const content = Buffer.from('verified FileX workbook bytes');
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: content.length,
    sourceSha256: createHash('sha256').update(content).digest('hex'),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });

  expect(session).toMatchObject({ sourceKind: 'filex', mode: 'edit' });
});

it('accepts a CSV source for a FileX edit session', async () => {
  const content = Buffer.from('item,quantity\r\nalpha,1\r\nbeta,2\r\n');
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'synthetic.csv',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'synthetic.csv',
    sourceBytes: content.length,
    sourceSha256: createHash('sha256').update(content).digest('hex'),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });

  expect(session).toMatchObject({
    sourceKind: 'filex',
    sourceFilename: 'synthetic.csv',
    filexPath: 'synthetic.csv',
    sourceBytes: content.length,
    mode: 'edit',
  });
});

it('rejects FileX session paths that escape the project root or incomplete source evidence', async () => {
  const validInput = {
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    sourceFilename: 'report.xlsx',
    sourceBytes: 12,
    sourceSha256: 'a'.repeat(64),
    leafSessionHash: 'b'.repeat(64),
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  };

  await expect(
    methods.createFilexOnlyOfficeSession({ ...validInput, filexPath: '../report.xlsx' }),
  ).rejects.toThrow('ONLYOFFICE_SESSION_INPUT_INVALID');
  await expect(
    methods.createFilexOnlyOfficeSession({ ...validInput, sourceSha256: '' }),
  ).rejects.toThrow('ONLYOFFICE_SESSION_INPUT_INVALID');
  await expect(
    methods.createFilexOnlyOfficeSession({ ...validInput, leafSessionHash: '' }),
  ).rejects.toThrow('ONLYOFFICE_SESSION_INPUT_INVALID');
  await expect(
    methods.createFilexOnlyOfficeSession({ ...validInput, filexTenantId: '' }),
  ).rejects.toThrow('ONLYOFFICE_SESSION_INPUT_INVALID');
  await expect(
    Reflect.apply(methods.createFilexOnlyOfficeSession, null, [{ ...validInput, mode: 'invalid' }]),
  ).rejects.toThrow('ONLYOFFICE_SESSION_INPUT_INVALID');
});

it('persists an idempotent FileX Office save operation and completes only after matching readback evidence', async () => {
  const content = Buffer.from('edited workbook bytes');
  const sha256 = createHash('sha256').update(content).digest('hex');
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'office-receipt-1',
    resultFileId: 'office-result-1',
    sha256: createHash('sha256').update(content).digest('hex'),
    bytes: content.length,
  });
  const operationInput = {
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'office-result-1',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256,
    bytes: content.length,
  };
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({ ...operationInput, sha256: 'f'.repeat(64) }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED');

  const started = await methods.beginOnlyOfficeFilexSaveOperation(operationInput);
  expect(started.status).toBe('pending');
  const storedOperation = JSON.parse(JSON.stringify(started.operation)) as Record<string, unknown>;
  expect(storedOperation).toEqual({
    operationId: operationInput.operationId,
    userId,
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    sessionId: session.sessionId,
    resultFileId: 'office-result-1',
    destinationPath: operationInput.destinationPath,
    sha256,
    bytes: content.length,
    status: 'pending',
  });
  await expect(methods.beginOnlyOfficeFilexSaveOperation(operationInput)).resolves.toEqual(started);
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      ...operationInput,
      operationId: 'd4464327-c810-4e52-a24c-bf6819e485ce',
    }),
  ).resolves.toEqual(started);
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      ...operationInput,
      operationId: 'e4464327-c810-4e52-a24c-bf6819e485ce',
      destinationPath: 'Documents/other.xlsx',
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
  await expect(
    methods.completeOnlyOfficeFilexSaveOperation({
      userId,
      accessScopeId: 'scope-1',
      filexProjectId: '764',
      filexResourceId: 'resource-a:revision-7',
      sessionId: session.sessionId,
      operationId: operationInput.operationId,
      destinationPath: operationInput.destinationPath,
      sha256: 'd'.repeat(64),
      bytes: content.length,
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT');
  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({ operationId: operationInput.operationId, status: 'pending' });

  const evidence = {
    userId,
    accessScopeId: 'scope-1',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    sessionId: session.sessionId,
    currentSessionId: session.sessionId,
    operationId: operationInput.operationId,
    destinationPath: operationInput.destinationPath,
    sha256,
    bytes: content.length,
  };
  await expect(methods.completeOnlyOfficeFilexSaveOperation(evidence)).resolves.toMatchObject({
    operationId: operationInput.operationId,
    status: 'complete',
    sha256,
    bytes: content.length,
  });
  await expect(methods.completeOnlyOfficeFilexSaveOperation(evidence)).resolves.toMatchObject({
    status: 'complete',
  });
  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({ operationId: operationInput.operationId, status: 'complete' });
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      ...operationInput,
      operationId: 'f4464327-c810-4e52-a24c-bf6819e485ce',
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
  await expect(
    Promise.all([
      methods.acknowledgeOnlyOfficeFilexSaveOperation(
        { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
        operationInput.operationId,
      ),
      methods.acknowledgeOnlyOfficeFilexSaveOperation(
        { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
        operationInput.operationId,
      ),
    ]),
  ).resolves.toEqual([true, true]);
  await expect(
    methods.acknowledgeOnlyOfficeFilexSaveOperation(
      { sessionId: session.sessionId, userId, accessScopeId: 'scope-1' },
      operationInput.operationId,
    ),
  ).resolves.toBe(true);
  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: session.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toBeNull();
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      ...operationInput,
      operationId: 'f4464327-c810-4e52-a24c-bf6819e485ce',
    }),
  ).resolves.toMatchObject({ status: 'pending' });
});

it('does not create a durable FileX save operation from an unbound receipt or destination folder', async () => {
  const content = Buffer.from('edited workbook bytes');
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  const input = {
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'not-a-session-result',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256: createHash('sha256').update(content).digest('hex'),
    bytes: content.length,
  };
  await expect(methods.beginOnlyOfficeFilexSaveOperation(input)).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED',
  );
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'office-receipt-1',
    resultFileId: 'office-result-1',
    sha256: createHash('sha256').update(content).digest('hex'),
    bytes: content.length,
  });
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      ...input,
      resultFileId: 'office-result-1',
      destinationPath: 'Documents/../report (Edited).xlsx',
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID');
});

it('recovers pending FileX saves through a new Office session after reload', async () => {
  const first = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  const originalExpiry = first.expiresAt;
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: first.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'reload-save-receipt',
    resultFileId: 'reload-result-file',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const operation = await methods.beginOnlyOfficeFilexSaveOperation({
    sessionId: first.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'reload-result-file',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const retainedSession = await mongoose.models.OnlyOfficeSession.findOne({
    sessionId: first.sessionId,
  }).lean();
  if (!retainedSession || Array.isArray(retainedSession)) {
    throw new Error('Expected one retained OnlyOffice session');
  }
  expect(retainedSession.expiresAt.getTime()).toBeGreaterThan(originalExpiry.getTime());
  await mongoose.models.OnlyOfficeSession.updateOne(
    { sessionId: first.sessionId },
    { $set: { expiresAt: new Date(Date.now() - 60_000) } },
  );
  const second = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'e'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });

  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: second.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({
    operationId: operation.operation.operationId,
    sessionId: first.sessionId,
    resultFileId: 'reload-result-file',
  });
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: second.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'new-session-save-receipt',
    resultFileId: 'new-session-result-file',
    sha256: 'f'.repeat(64),
    bytes: 32,
  });
  await expect(
    methods.beginOnlyOfficeFilexSaveOperation({
      sessionId: second.sessionId,
      userId,
      accessScopeId: 'scope-1',
      operationId: 'd4464327-c810-4e52-a24c-bf6819e485ce',
      resultFileId: 'new-session-result-file',
      destinationPath: 'Documents/report (Edited 2).xlsx',
      sha256: 'f'.repeat(64),
      bytes: 32,
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
  await expect(
    methods.completeOnlyOfficeFilexSaveOperation({
      userId,
      accessScopeId: 'scope-1',
      filexProjectId: '764',
      filexResourceId: 'resource-a:revision-7',
      sessionId: first.sessionId,
      operationId: operation.operation.operationId,
      destinationPath: operation.operation.destinationPath,
      sha256: operation.operation.sha256,
      bytes: operation.operation.bytes,
    }),
  ).resolves.toMatchObject({ status: 'complete' });
});

it('recovers completed but unacknowledged FileX saves through a new Office session', async () => {
  const first = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: first.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'lost-response-receipt',
    resultFileId: 'lost-response-result',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const operation = await methods.beginOnlyOfficeFilexSaveOperation({
    sessionId: first.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'lost-response-result',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  await methods.completeOnlyOfficeFilexSaveOperation({
    userId,
    accessScopeId: 'scope-1',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    sessionId: first.sessionId,
    operationId: operation.operation.operationId,
    destinationPath: operation.operation.destinationPath,
    sha256: operation.operation.sha256,
    bytes: operation.operation.bytes,
  });
  await mongoose.models.OnlyOfficeSession.updateOne(
    { sessionId: first.sessionId },
    { $set: { expiresAt: new Date(Date.now() - 60_000) } },
  );
  const second = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'e'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });

  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: second.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({
    operationId: operation.operation.operationId,
    sessionId: first.sessionId,
    resultFileId: 'lost-response-result',
    status: 'complete',
  });
  await expect(
    methods.acknowledgeOnlyOfficeFilexSaveOperation(
      { sessionId: second.sessionId, userId, accessScopeId: 'scope-1' },
      operation.operation.operationId,
    ),
  ).resolves.toBe(true);
  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: second.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toBeNull();
});

it('rejects revoked owners but permits expired pending saves through a live recovery session', async () => {
  const session = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'revoked-session-receipt',
    resultFileId: 'revoked-session-result',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const operation = await methods.beginOnlyOfficeFilexSaveOperation({
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'c4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'revoked-session-result',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const recoverySession = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'e'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  const evidence = {
    userId,
    accessScopeId: 'scope-1',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    sessionId: session.sessionId,
    currentSessionId: recoverySession.sessionId,
    operationId: operation.operation.operationId,
    destinationPath: operation.operation.destinationPath,
    sha256: operation.operation.sha256,
    bytes: operation.operation.bytes,
  };

  await methods.revokeOnlyOfficeSession({
    sessionId: session.sessionId,
    userId,
    accessScopeId: 'scope-1',
  });
  await expect(methods.getOnlyOfficeFilexSaveOperation(evidence)).resolves.toBeNull();

  await mongoose.models.OnlyOfficeSession.updateOne(
    { sessionId: session.sessionId },
    { $set: { state: 'open', expiresAt: new Date(Date.now() - 60_000) } },
  );
  await expect(methods.getOnlyOfficeFilexSaveOperation(evidence)).resolves.toMatchObject({
    status: 'pending',
  });
  await expect(
    methods.getOnlyOfficeFilexSaveOperation({ ...evidence, accessScopeId: 'different-scope' }),
  ).resolves.toBeNull();
});

it('records verified FileX saves when the owner is revoked after upload authorization', async () => {
  const owner = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'b'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  await methods.recordOnlyOfficeSaveReceipt({
    sessionId: owner.sessionId,
    userId,
    accessScopeId: 'scope-1',
    receiptId: 'revocation-race-receipt',
    resultFileId: 'revocation-race-result',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const operation = await methods.beginOnlyOfficeFilexSaveOperation({
    sessionId: owner.sessionId,
    userId,
    accessScopeId: 'scope-1',
    operationId: 'd4464327-c810-4e52-a24c-bf6819e485ce',
    resultFileId: 'revocation-race-result',
    destinationPath: 'Documents/report (Edited).xlsx',
    sha256: 'd'.repeat(64),
    bytes: 32,
  });
  const recovery = await methods.createFilexOnlyOfficeSession({
    userId,
    filexTenantId: 'leaf-tenant',
    accessScopeId: 'scope-1',
    conversationId: 'filex-764',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    filexPath: 'Documents/report.xlsx',
    leafSessionHash: 'e'.repeat(64),
    sourceFilename: 'report.xlsx',
    sourceBytes: 32,
    sourceSha256: 'c'.repeat(64),
    mode: 'edit',
    ttlSeconds: 600,
    maxFileBytes: 10_000,
  });
  const evidence = {
    userId,
    accessScopeId: 'scope-1',
    filexProjectId: '764',
    filexResourceId: 'resource-a:revision-7',
    sessionId: owner.sessionId,
    currentSessionId: recovery.sessionId,
    operationId: operation.operation.operationId,
    destinationPath: operation.operation.destinationPath,
    sha256: operation.operation.sha256,
    bytes: operation.operation.bytes,
  };

  await expect(methods.getOnlyOfficeFilexSaveOperation(evidence)).resolves.toMatchObject({
    status: 'pending',
  });
  await methods.revokeOnlyOfficeSession({
    sessionId: owner.sessionId,
    userId,
    accessScopeId: 'scope-1',
  });

  await expect(methods.completeOnlyOfficeFilexSaveOperation(evidence)).resolves.toMatchObject({
    status: 'complete',
  });
  await expect(
    methods.getPendingOnlyOfficeFilexSaveOperation({
      sessionId: recovery.sessionId,
      userId,
      accessScopeId: 'scope-1',
    }),
  ).resolves.toMatchObject({ status: 'complete' });
  await expect(
    methods.acknowledgeOnlyOfficeFilexSaveOperation(
      { sessionId: recovery.sessionId, userId, accessScopeId: 'scope-1' },
      operation.operation.operationId,
    ),
  ).resolves.toBe(true);
});

it('allows only one concurrent FileX save operation across Office sessions', async () => {
  const sessions = await Promise.all(
    ['a', 'b'].map((suffix) =>
      methods.createFilexOnlyOfficeSession({
        userId,
        filexTenantId: 'leaf-tenant',
        accessScopeId: 'scope-1',
        conversationId: 'filex-764',
        filexProjectId: '764',
        filexResourceId: 'resource-a:revision-7',
        filexPath: 'Documents/report.xlsx',
        leafSessionHash: suffix.repeat(64),
        sourceFilename: 'report.xlsx',
        sourceBytes: 32,
        sourceSha256: 'c'.repeat(64),
        mode: 'edit',
        ttlSeconds: 600,
        maxFileBytes: 10_000,
      }),
    ),
  );
  await Promise.all(
    sessions.map((session, index) =>
      methods.recordOnlyOfficeSaveReceipt({
        sessionId: session.sessionId,
        userId,
        accessScopeId: 'scope-1',
        receiptId: `parallel-receipt-${index}`,
        resultFileId: `parallel-result-${index}`,
        sha256: String(index).repeat(64),
        bytes: 32,
      }),
    ),
  );

  const attempts = await Promise.allSettled(
    sessions.map((session, index) =>
      methods.beginOnlyOfficeFilexSaveOperation({
        sessionId: session.sessionId,
        userId,
        accessScopeId: 'scope-1',
        operationId: `c4464327-c810-4e52-a24c-bf6819e485c${index}`,
        resultFileId: `parallel-result-${index}`,
        destinationPath: `Documents/report (Edited ${index}).xlsx`,
        sha256: String(index).repeat(64),
        bytes: 32,
      }),
    ),
  );
  expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
  expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
  expect(attempts.find((attempt) => attempt.status === 'rejected')?.reason).toHaveProperty(
    'message',
    'ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED',
  );
});
