import { randomUUID } from 'crypto';
import type { Model } from 'mongoose';
import type {
  CreateOnlyOfficeSessionInput,
  CreateFilexOnlyOfficeSessionInput,
  IConversation,
  IOnlyOfficeSession,
  IMongoFile,
  OnlyOfficeFilexSaveOperationInput,
  OnlyOfficeFilexSaveOperationLookupEvidence,
  OnlyOfficeFilexSaveOperationRecord,
  OnlyOfficeFilexSaveOperationResult,
  OnlyOfficeFilexSaveUploadEvidence,
  OnlyOfficeSaveReceiptInput,
  OnlyOfficeSaveReceiptRecord,
  OnlyOfficeSessionScope,
} from '~/types';

const MAX_TTL_SECONDS = 60 * 60;
const MAX_SAVE_RECEIPTS = 64;
const ATTACHMENT_OFFICE_EXTENSION = /\.(docx|xlsx|pptx)$/i;
const FILEX_OFFICE_EXTENSION = /\.(docx|xlsx|pptx|csv)$/i;

function sessionPredicate(scope: OnlyOfficeSessionScope) {
  return {
    sessionId: scope.sessionId,
    userId: scope.userId,
    tenantId: scope.tenantId,
    accessScopeId: scope.accessScopeId,
  };
}

export function createOnlyOfficeSessionMethods(mongoose: typeof import('mongoose')): {
  createOnlyOfficeSession: (input: CreateOnlyOfficeSessionInput) => Promise<IOnlyOfficeSession>;
  createFilexOnlyOfficeSession: (
    input: CreateFilexOnlyOfficeSessionInput,
  ) => Promise<IOnlyOfficeSession>;
  getActiveOnlyOfficeSession: (scope: OnlyOfficeSessionScope) => Promise<IOnlyOfficeSession | null>;
  getActiveOnlyOfficeSessionById: (
    sessionId: string,
    documentKey: string,
  ) => Promise<IOnlyOfficeSession | null>;
  getOnlyOfficeSessionById: (
    sessionId: string,
    documentKey: string,
  ) => Promise<IOnlyOfficeSession | null>;
  getScopedOnlyOfficeSession: (scope: OnlyOfficeSessionScope) => Promise<IOnlyOfficeSession | null>;
  hasOnlyOfficeSaveReceipt: (scope: OnlyOfficeSessionScope, receiptId: string) => Promise<boolean>;
  getOnlyOfficeSaveReceipt: (
    scope: OnlyOfficeSessionScope,
    receiptId: string,
  ) => Promise<OnlyOfficeSaveReceiptRecord | null>;
  recordOnlyOfficeSaveReceipt: (input: OnlyOfficeSaveReceiptInput) => Promise<boolean>;
  beginOnlyOfficeFilexSaveOperation: (
    input: OnlyOfficeFilexSaveOperationInput,
  ) => Promise<OnlyOfficeFilexSaveOperationResult>;
  getPendingOnlyOfficeFilexSaveOperation: (
    scope: OnlyOfficeSessionScope,
  ) => Promise<OnlyOfficeFilexSaveOperationRecord | null>;
  acknowledgeOnlyOfficeFilexSaveOperation: (
    scope: OnlyOfficeSessionScope,
    operationId: string,
  ) => Promise<boolean>;
  completeOnlyOfficeFilexSaveOperation: (
    input: OnlyOfficeFilexSaveUploadEvidence,
  ) => Promise<OnlyOfficeFilexSaveOperationRecord>;
  getOnlyOfficeFilexSaveOperation: (
    input: OnlyOfficeFilexSaveOperationLookupEvidence,
  ) => Promise<OnlyOfficeFilexSaveOperationRecord | null>;
  revokeOnlyOfficeSession: (scope: OnlyOfficeSessionScope) => Promise<boolean>;
} {
  const Session = mongoose.models.OnlyOfficeSession as Model<IOnlyOfficeSession>;
  const File = mongoose.models.File as Model<IMongoFile>;
  const Conversation = mongoose.models.Conversation as Model<IConversation>;
  const Message = mongoose.models.Message;

  async function findConversationAttachment(
    fileId: string,
    userId: string,
    conversationId: string,
    tenantId?: string,
  ): Promise<IMongoFile | null> {
    const scope = { conversationId, user: userId, ...(tenantId ? { tenantId } : {}) };
    const [conversation, legacyAttachment, messageAttachment, file] = await Promise.all([
      Conversation.exists(scope),
      Conversation.exists({ ...scope, files: fileId }),
      Message.exists({ ...scope, 'files.file_id': fileId }),
      File.findOne({
        file_id: fileId,
        user: userId,
        context: 'message_attachment',
        ...(tenantId ? { tenantId } : {}),
        $or: [{ conversationId }, { conversationId: null }],
      })
        .select('file_id user conversationId tenantId bytes filename updatedAt')
        .exec(),
    ]);
    return conversation && (legacyAttachment || messageAttachment) ? file : null;
  }

  async function createOnlyOfficeSession(
    input: CreateOnlyOfficeSessionInput,
  ): Promise<IOnlyOfficeSession> {
    if (
      !input.userId ||
      !input.accessScopeId ||
      !input.conversationId ||
      !input.sourceFileId ||
      !Number.isInteger(input.ttlSeconds) ||
      input.ttlSeconds < 60 ||
      input.ttlSeconds > MAX_TTL_SECONDS ||
      !Number.isSafeInteger(input.maxFileBytes) ||
      input.maxFileBytes < 1
    ) {
      throw new Error('ONLYOFFICE_SESSION_INPUT_INVALID');
    }

    const file = await findConversationAttachment(
      input.sourceFileId,
      input.userId,
      input.conversationId,
      input.tenantId,
    );
    if (!file) throw new Error('ONLYOFFICE_SOURCE_FILE_NOT_FOUND');
    if (!ATTACHMENT_OFFICE_EXTENSION.test(file.filename))
      throw new Error('ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
    if (file.bytes > input.maxFileBytes) throw new Error('ONLYOFFICE_SOURCE_FILE_TOO_LARGE');
    if (!file.updatedAt) throw new Error('ONLYOFFICE_SOURCE_REVISION_UNAVAILABLE');

    const now = new Date();
    return Session.create({
      sessionId: randomUUID(),
      documentKey: randomUUID(),
      userId: input.userId,
      tenantId: input.tenantId,
      accessScopeId: input.accessScopeId,
      conversationId: input.conversationId,
      sourceFileId: file.file_id,
      sourceUpdatedAt: file.updatedAt,
      sourceBytes: file.bytes,
      sourceFilename: file.filename,
      mode: input.mode ?? 'edit',
      expiresAt: new Date(now.getTime() + input.ttlSeconds * 1000),
      state: 'open',
      saveReceiptIds: [],
      saveReceipts: [],
      filexSaveOperations: [],
    });
  }

  async function createFilexOnlyOfficeSession(
    input: CreateFilexOnlyOfficeSessionInput,
  ): Promise<IOnlyOfficeSession> {
    if (
      !input.userId ||
      !input.accessScopeId ||
      !input.filexTenantId ||
      (input.mode !== undefined && input.mode !== 'view' && input.mode !== 'edit') ||
      !/^[1-9]\d{0,15}$/.test(input.filexProjectId) ||
      !input.filexResourceId ||
      input.filexResourceId.length > 256 ||
      !/^[a-f0-9]{64}$/.test(input.leafSessionHash) ||
      !input.filexPath ||
      input.filexPath.length > 2048 ||
      input.filexPath.startsWith('/') ||
      input.filexPath.split('/').some((part) => !part || part === '.' || part === '..') ||
      !(
        FILEX_OFFICE_EXTENSION.test(input.sourceFilename) ||
        (input.mode === 'view' && /\.pdf$/i.test(input.sourceFilename))
      ) ||
      !Number.isSafeInteger(input.sourceBytes) ||
      input.sourceBytes < 1 ||
      input.sourceBytes > input.maxFileBytes ||
      !/^[a-f0-9]{64}$/.test(input.sourceSha256) ||
      !Number.isInteger(input.ttlSeconds) ||
      input.ttlSeconds < 60 ||
      input.ttlSeconds > MAX_TTL_SECONDS ||
      !Number.isSafeInteger(input.maxFileBytes) ||
      input.maxFileBytes < 1
    ) {
      throw new Error('ONLYOFFICE_SESSION_INPUT_INVALID');
    }
    const now = new Date();
    return Session.create({
      sessionId: randomUUID(),
      documentKey: randomUUID(),
      userId: input.userId,
      tenantId: input.tenantId,
      filexTenantId: input.filexTenantId,
      accessScopeId: input.accessScopeId,
      conversationId: input.conversationId,
      sourceFileId: `filex:${input.filexProjectId}:${input.filexPath}`,
      sourceKind: 'filex',
      filexProjectId: input.filexProjectId,
      filexResourceId: input.filexResourceId,
      filexPath: input.filexPath,
      leafSessionHash: input.leafSessionHash,
      sourceSha256: input.sourceSha256,
      sourceUpdatedAt: now,
      sourceBytes: input.sourceBytes,
      sourceFilename: input.sourceFilename,
      mode: input.mode ?? 'view',
      expiresAt: new Date(now.getTime() + input.ttlSeconds * 1000),
      state: 'open',
      saveReceiptIds: [],
      saveReceipts: [],
      filexSaveOperations: [],
    });
  }

  async function getActiveOnlyOfficeSessionById(
    sessionId: string,
    documentKey: string,
  ): Promise<IOnlyOfficeSession | null> {
    if (!sessionId || sessionId.length > 64 || !documentKey || documentKey.length > 256) {
      throw new Error('ONLYOFFICE_SESSION_ID_INVALID');
    }
    const session = await Session.findOne({
      sessionId,
      documentKey,
      state: 'open',
      expiresAt: { $gt: new Date() },
    }).exec();
    if (!session) return null;
    if (session.sourceKind === 'filex') return session;
    const currentFile = await findConversationAttachment(
      session.sourceFileId,
      session.userId,
      session.conversationId,
      session.tenantId,
    );
    if (!currentFile || currentFile.updatedAt?.getTime() !== session.sourceUpdatedAt.getTime())
      return null;
    return session;
  }

  async function getOnlyOfficeSessionById(
    sessionId: string,
    documentKey: string,
  ): Promise<IOnlyOfficeSession | null> {
    if (!sessionId || sessionId.length > 64 || !documentKey || documentKey.length > 256) {
      throw new Error('ONLYOFFICE_SESSION_ID_INVALID');
    }
    return Session.findOne({
      sessionId,
      documentKey,
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
    }).exec();
  }

  async function hasOnlyOfficeSaveReceipt(
    scope: OnlyOfficeSessionScope,
    receiptId: string,
  ): Promise<boolean> {
    return (
      (await Session.exists({
        ...sessionPredicate(scope),
        saveReceiptIds: receiptId,
      })) !== null
    );
  }

  async function getOnlyOfficeSaveReceipt(
    scope: OnlyOfficeSessionScope,
    receiptId: string,
  ): Promise<OnlyOfficeSaveReceiptRecord | null> {
    if (!receiptId || receiptId.length > 200) {
      throw new Error('ONLYOFFICE_SAVE_RECEIPT_INVALID');
    }
    const session = await Session.findOne({
      ...sessionPredicate(scope),
      'saveReceipts.receiptId': receiptId,
    }).exec();
    const receipt = session?.saveReceipts?.find((entry) => entry.receiptId === receiptId);
    return receipt ? { receiptId: receipt.receiptId, resultFileId: receipt.resultFileId } : null;
  }

  async function getScopedOnlyOfficeSession(
    scope: OnlyOfficeSessionScope,
  ): Promise<IOnlyOfficeSession | null> {
    if (!scope.sessionId || !scope.userId || !scope.accessScopeId) {
      throw new Error('ONLYOFFICE_SESSION_SCOPE_INVALID');
    }
    return Session.findOne({
      ...sessionPredicate(scope),
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
    }).exec();
  }

  async function getActiveOnlyOfficeSession(
    scope: OnlyOfficeSessionScope,
  ): Promise<IOnlyOfficeSession | null> {
    if (!scope.sessionId || !scope.userId || !scope.accessScopeId) {
      throw new Error('ONLYOFFICE_SESSION_SCOPE_INVALID');
    }
    const session = await Session.findOne({
      ...sessionPredicate(scope),
      state: 'open',
      expiresAt: { $gt: new Date() },
    }).exec();
    if (!session) return null;

    if (session.sourceKind === 'filex') return session;
    const currentFile = await findConversationAttachment(
      session.sourceFileId,
      session.userId,
      session.conversationId,
      session.tenantId,
    );
    if (!currentFile || currentFile.updatedAt?.getTime() !== session.sourceUpdatedAt.getTime()) {
      return null;
    }
    return session;
  }

  async function recordOnlyOfficeSaveReceipt(input: OnlyOfficeSaveReceiptInput): Promise<boolean> {
    if (
      !input.receiptId ||
      input.receiptId.length > 200 ||
      !input.resultFileId ||
      input.resultFileId.length > 256 ||
      ((input.sha256 !== undefined || input.bytes !== undefined) &&
        (!input.sha256 ||
          !/^[a-f0-9]{64}$/.test(input.sha256) ||
          input.bytes === undefined ||
          !Number.isSafeInteger(input.bytes) ||
          input.bytes < 1))
    ) {
      throw new Error('ONLYOFFICE_SAVE_RECEIPT_INVALID');
    }
    const result = await Session.updateOne(
      {
        ...sessionPredicate(input),
        state: 'open',
        expiresAt: { $gt: new Date() },
        saveReceiptIds: { $ne: input.receiptId },
        $expr: { $lt: [{ $size: { $ifNull: ['$saveReceiptIds', []] } }, MAX_SAVE_RECEIPTS] },
      },
      {
        $addToSet: { saveReceiptIds: input.receiptId },
        $push: {
          saveReceipts: {
            receiptId: input.receiptId,
            resultFileId: input.resultFileId,
            sha256: input.sha256,
            bytes: input.bytes,
          },
        },
        $set: {
          resultFileId: input.resultFileId,
          ...(input.complete ? { state: 'saved', savedAt: new Date() } : {}),
        },
      },
    ).exec();
    if (result.modifiedCount === 1) return true;
    const existing = await getOnlyOfficeSaveReceipt(input, input.receiptId);
    return existing?.resultFileId === input.resultFileId;
  }

  function validateFilexSaveOperation(input: OnlyOfficeFilexSaveOperationInput): void {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        input.operationId,
      ) ||
      !input.resultFileId ||
      input.resultFileId.length > 256 ||
      !input.destinationPath ||
      input.destinationPath.length > 2048 ||
      input.destinationPath.startsWith('/') ||
      input.destinationPath.includes('\\') ||
      input.destinationPath.split('/').some((part) => !part || part === '.' || part === '..') ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !Number.isSafeInteger(input.bytes) ||
      input.bytes < 1
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID');
    }
  }

  function sameFilexSaveOperation(
    existing: OnlyOfficeFilexSaveOperationRecord,
    input: OnlyOfficeFilexSaveOperationInput,
    session: IOnlyOfficeSession,
  ): boolean {
    return (
      existing.userId === input.userId &&
      existing.filexProjectId === session.filexProjectId &&
      existing.filexResourceId === session.filexResourceId &&
      existing.sessionId === input.sessionId &&
      existing.resultFileId === input.resultFileId &&
      existing.destinationPath === input.destinationPath &&
      existing.sha256 === input.sha256 &&
      existing.bytes === input.bytes
    );
  }

  async function beginOnlyOfficeFilexSaveOperation(
    input: OnlyOfficeFilexSaveOperationInput,
  ): Promise<OnlyOfficeFilexSaveOperationResult> {
    validateFilexSaveOperation(input);
    const session = await Session.findOne({
      ...sessionPredicate(input),
      sourceKind: 'filex',
      mode: 'edit',
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
      saveReceipts: {
        $elemMatch: { resultFileId: input.resultFileId, sha256: input.sha256, bytes: input.bytes },
      },
    }).exec();
    if (!session || !session.filexProjectId || !session.filexResourceId || !session.filexPath) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED');
    }
    const unresolved = await Session.findOne({
      _id: { $ne: session._id },
      userId: session.userId,
      tenantId: session.tenantId,
      accessScopeId: session.accessScopeId,
      sourceKind: 'filex',
      mode: 'edit',
      filexTenantId: session.filexTenantId,
      filexProjectId: session.filexProjectId,
      filexResourceId: session.filexResourceId,
      filexPath: session.filexPath,
      state: { $in: ['open', 'saved'] },
      $or: [
        { 'filexSaveOperations.status': 'pending' },
        {
          filexSaveOperations: {
            $elemMatch: { status: 'complete', acknowledgedAt: { $exists: false } },
          },
        },
      ],
    }).exec();
    if (unresolved) throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
    const pending = session.filexSaveOperations?.find((entry) => entry.status === 'pending');
    if (pending) {
      if (!sameFilexSaveOperation(pending, input, session)) {
        throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
      }
      return { status: pending.status, operation: pending };
    }
    if (
      session.filexSaveOperations?.some(
        (entry) => entry.status === 'complete' && !entry.acknowledgedAt,
      )
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
    }
    const existing = session.filexSaveOperations?.find(
      (entry) => entry.operationId === input.operationId,
    );
    if (existing) {
      if (!sameFilexSaveOperation(existing, input, session)) {
        throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT');
      }
      return { status: existing.status, operation: existing };
    }
    if ((session.filexSaveOperations?.length ?? 0) >= MAX_SAVE_RECEIPTS) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_LIMIT');
    }
    const operation: OnlyOfficeFilexSaveOperationRecord = {
      operationId: input.operationId,
      userId: input.userId,
      filexProjectId: session.filexProjectId,
      filexResourceId: session.filexResourceId,
      sessionId: input.sessionId,
      resultFileId: input.resultFileId,
      destinationPath: input.destinationPath,
      sha256: input.sha256,
      bytes: input.bytes,
      status: 'pending',
    };
    let saved;
    try {
      saved = await Session.updateOne(
        {
          _id: session._id,
          ...sessionPredicate(input),
          sourceKind: 'filex',
          mode: 'edit',
          state: { $in: ['open', 'saved'] },
          expiresAt: { $gt: new Date() },
          saveReceipts: {
            $elemMatch: {
              resultFileId: input.resultFileId,
              sha256: input.sha256,
              bytes: input.bytes,
            },
          },
          $and: [
            { filexSaveOperations: { $not: { $elemMatch: { operationId: input.operationId } } } },
            { filexSaveOperations: { $not: { $elemMatch: { status: 'pending' } } } },
          ],
        },
        {
          $push: { filexSaveOperations: { $each: [operation], $slice: -MAX_SAVE_RECEIPTS } },
          $max: { expiresAt: new Date(Date.now() + MAX_TTL_SECONDS * 1_000) },
        },
      ).exec();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
        throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNRESOLVED');
      }
      throw error;
    }
    const stored = await Session.findOne({
      ...sessionPredicate(input),
      sessionId: input.sessionId,
      'filexSaveOperations.operationId': input.operationId,
    }).exec();
    const persisted = stored?.filexSaveOperations?.find(
      (entry) => entry.operationId === input.operationId,
    );
    if (persisted && stored && sameFilexSaveOperation(persisted, input, stored)) {
      return { status: persisted.status, operation: persisted };
    }
    const current = await Session.findOne({
      ...sessionPredicate(input),
      sessionId: input.sessionId,
      'filexSaveOperations.status': 'pending',
    }).exec();
    const currentPending = current?.filexSaveOperations?.find(
      (entry) => entry.status === 'pending',
    );
    if (current && currentPending && sameFilexSaveOperation(currentPending, input, current)) {
      return { status: currentPending.status, operation: currentPending };
    }
    throw new Error(
      saved.modifiedCount === 0
        ? 'ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT'
        : 'ONLYOFFICE_FILEX_SAVE_OPERATION_PERSIST_FAILED',
    );
  }

  async function getPendingOnlyOfficeFilexSaveOperation(
    scope: OnlyOfficeSessionScope,
  ): Promise<OnlyOfficeFilexSaveOperationRecord | null> {
    if (!scope.sessionId || !scope.userId || !scope.accessScopeId) {
      throw new Error('ONLYOFFICE_SESSION_SCOPE_INVALID');
    }
    const currentSession = await Session.findOne({
      ...sessionPredicate(scope),
      sourceKind: 'filex',
      mode: 'edit',
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
    }).exec();
    if (
      !currentSession?.filexProjectId ||
      !currentSession.filexResourceId ||
      !currentSession.filexPath
    ) {
      return null;
    }
    const pendingSession = await Session.findOne({
      userId: currentSession.userId,
      tenantId: currentSession.tenantId,
      accessScopeId: currentSession.accessScopeId,
      sourceKind: 'filex',
      mode: 'edit',
      filexTenantId: currentSession.filexTenantId,
      filexProjectId: currentSession.filexProjectId,
      filexResourceId: currentSession.filexResourceId,
      filexPath: currentSession.filexPath,
      $or: [
        {
          state: { $in: ['open', 'saved'] },
          'filexSaveOperations.status': 'pending',
        },
        {
          filexSaveOperations: {
            $elemMatch: { status: 'complete', acknowledgedAt: { $exists: false } },
          },
        },
      ],
    }).exec();
    return (
      pendingSession?.filexSaveOperations?.find(
        (entry) =>
          entry.status === 'pending' || (entry.status === 'complete' && !entry.acknowledgedAt),
      ) ?? null
    );
  }

  async function acknowledgeOnlyOfficeFilexSaveOperation(
    scope: OnlyOfficeSessionScope,
    operationId: string,
  ): Promise<boolean> {
    if (!scope.sessionId || !scope.userId || !scope.accessScopeId || !operationId) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID');
    }
    const currentSession = await Session.findOne({
      ...sessionPredicate(scope),
      sourceKind: 'filex',
      mode: 'edit',
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
    }).exec();
    if (
      !currentSession?.filexProjectId ||
      !currentSession.filexResourceId ||
      !currentSession.filexPath
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_UNAUTHORIZED');
    }
    const matchingSession = await Session.findOne({
      userId: currentSession.userId,
      tenantId: currentSession.tenantId,
      accessScopeId: currentSession.accessScopeId,
      sourceKind: 'filex',
      mode: 'edit',
      filexTenantId: currentSession.filexTenantId,
      filexProjectId: currentSession.filexProjectId,
      filexResourceId: currentSession.filexResourceId,
      filexPath: currentSession.filexPath,
      'filexSaveOperations.operationId': operationId,
    }).exec();
    const operation = matchingSession?.filexSaveOperations?.find(
      (entry) => entry.operationId === operationId,
    );
    if (!matchingSession || !operation || operation.status !== 'complete') {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT');
    }
    if (operation.acknowledgedAt) return true;
    const result = await Session.updateOne(
      {
        _id: matchingSession._id,
        filexSaveOperations: {
          $elemMatch: {
            operationId,
            status: 'complete',
            acknowledgedAt: { $exists: false },
          },
        },
      },
      { $set: { 'filexSaveOperations.$.acknowledgedAt': new Date() } },
    ).exec();
    if (result.modifiedCount === 1) return true;
    const acknowledged = await Session.exists({
      _id: matchingSession._id,
      filexSaveOperations: {
        $elemMatch: {
          operationId,
          status: 'complete',
          acknowledgedAt: { $exists: true },
        },
      },
    }).exec();
    return acknowledged != null;
  }

  async function completeOnlyOfficeFilexSaveOperation(
    input: OnlyOfficeFilexSaveUploadEvidence,
  ): Promise<OnlyOfficeFilexSaveOperationRecord> {
    if (
      !input.userId ||
      !input.filexProjectId ||
      !input.filexResourceId ||
      !input.sessionId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        input.operationId,
      ) ||
      !input.destinationPath ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !Number.isSafeInteger(input.bytes) ||
      input.bytes < 1
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_INVALID');
    }
    const session = await Session.findOne({
      sessionId: input.sessionId,
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : { tenantId: { $exists: false } }),
      accessScopeId: input.accessScopeId,
      sourceKind: 'filex',
      filexProjectId: input.filexProjectId,
      filexResourceId: input.filexResourceId,
      mode: 'edit',
      filexSaveOperations: { $elemMatch: { operationId: input.operationId } },
    }).exec();
    const existing = session?.filexSaveOperations?.find(
      (entry) => entry.operationId === input.operationId,
    );
    if (
      !session ||
      !existing ||
      existing.destinationPath !== input.destinationPath ||
      existing.sha256 !== input.sha256 ||
      existing.bytes !== input.bytes
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_CONFLICT');
    }
    if (existing.status === 'complete') return existing;
    const savedAt = new Date();
    const result = await Session.updateOne(
      {
        _id: session._id,
        sessionId: input.sessionId,
        userId: input.userId,
        ...(input.tenantId ? { tenantId: input.tenantId } : { tenantId: { $exists: false } }),
        accessScopeId: input.accessScopeId,
        filexProjectId: input.filexProjectId,
        filexResourceId: input.filexResourceId,
        filexSaveOperations: {
          $elemMatch: {
            operationId: input.operationId,
            destinationPath: input.destinationPath,
            sha256: input.sha256,
            bytes: input.bytes,
            status: 'pending',
          },
        },
      },
      {
        $set: {
          'filexSaveOperations.$.status': 'complete',
          'filexSaveOperations.$.savedAt': savedAt,
        },
      },
    ).exec();
    const updated = await Session.findOne({
      sessionId: input.sessionId,
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : { tenantId: { $exists: false } }),
      accessScopeId: input.accessScopeId,
      filexProjectId: input.filexProjectId,
      filexResourceId: input.filexResourceId,
      'filexSaveOperations.operationId': input.operationId,
    }).exec();
    const completed = updated?.filexSaveOperations?.find(
      (entry) => entry.operationId === input.operationId,
    );
    if (
      !completed ||
      completed.status !== 'complete' ||
      (result.modifiedCount === 0 && !completed.savedAt)
    ) {
      throw new Error('ONLYOFFICE_FILEX_SAVE_OPERATION_PERSIST_FAILED');
    }
    return completed;
  }

  async function getOnlyOfficeFilexSaveOperation(
    input: OnlyOfficeFilexSaveOperationLookupEvidence,
  ): Promise<OnlyOfficeFilexSaveOperationRecord | null> {
    const ownerSession = await Session.findOne({
      sessionId: input.sessionId,
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : { tenantId: { $exists: false } }),
      accessScopeId: input.accessScopeId,
      sourceKind: 'filex',
      filexProjectId: input.filexProjectId,
      filexResourceId: input.filexResourceId,
      state: { $in: ['open', 'saved'] },
      'filexSaveOperations.operationId': input.operationId,
    }).exec();
    const operation = ownerSession?.filexSaveOperations?.find(
      (entry) => entry.operationId === input.operationId,
    );
    if (
      !ownerSession?.filexPath ||
      !operation ||
      operation.destinationPath !== input.destinationPath ||
      operation.sha256 !== input.sha256 ||
      operation.bytes !== input.bytes
    ) {
      return null;
    }
    const currentSession = await Session.findOne({
      sessionId: input.currentSessionId,
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : { tenantId: { $exists: false } }),
      accessScopeId: input.accessScopeId,
      sourceKind: 'filex',
      mode: 'edit',
      filexTenantId: ownerSession.filexTenantId,
      filexProjectId: input.filexProjectId,
      filexResourceId: input.filexResourceId,
      filexPath: ownerSession.filexPath,
      state: { $in: ['open', 'saved'] },
      expiresAt: { $gt: new Date() },
    }).exec();
    if (!currentSession) return null;
    return operation;
  }

  async function revokeOnlyOfficeSession(scope: OnlyOfficeSessionScope): Promise<boolean> {
    const result = await Session.updateOne(
      { ...sessionPredicate(scope), state: 'open' },
      { $set: { state: 'revoked', revokedAt: new Date() } },
    ).exec();
    return result.modifiedCount === 1;
  }

  return {
    createOnlyOfficeSession,
    createFilexOnlyOfficeSession,
    getActiveOnlyOfficeSession,
    getActiveOnlyOfficeSessionById,
    getOnlyOfficeSessionById,
    getScopedOnlyOfficeSession,
    hasOnlyOfficeSaveReceipt,
    getOnlyOfficeSaveReceipt,
    recordOnlyOfficeSaveReceipt,
    beginOnlyOfficeFilexSaveOperation,
    getPendingOnlyOfficeFilexSaveOperation,
    acknowledgeOnlyOfficeFilexSaveOperation,
    completeOnlyOfficeFilexSaveOperation,
    getOnlyOfficeFilexSaveOperation,
    revokeOnlyOfficeSession,
  };
}

export type OnlyOfficeSessionMethods = ReturnType<typeof createOnlyOfficeSessionMethods>;
