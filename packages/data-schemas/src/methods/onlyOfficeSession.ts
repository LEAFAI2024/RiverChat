import { randomUUID } from 'crypto';
import type { Model } from 'mongoose';
import type {
  CreateOnlyOfficeSessionInput,
  IConversation,
  IOnlyOfficeSession,
  IMongoFile,
  OnlyOfficeSaveReceiptInput,
  OnlyOfficeSessionScope,
} from '~/types';

const MAX_TTL_SECONDS = 60 * 60;
const MAX_SAVE_RECEIPTS = 64;
const OFFICE_EXTENSION = /\.(docx|xlsx|pptx)$/i;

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
  recordOnlyOfficeSaveReceipt: (input: OnlyOfficeSaveReceiptInput) => Promise<boolean>;
  revokeOnlyOfficeSession: (scope: OnlyOfficeSessionScope) => Promise<boolean>;
} {
  const Session = mongoose.models.OnlyOfficeSession as Model<IOnlyOfficeSession>;
  const File = mongoose.models.File as Model<IMongoFile>;
  const Conversation = mongoose.models.Conversation as Model<IConversation>;

  async function findConversationAttachment(
    fileId: string,
    userId: string,
    conversationId: string,
    tenantId?: string,
  ): Promise<IMongoFile | null> {
    const [conversation, file] = await Promise.all([
      Conversation.exists({
        conversationId,
        user: userId,
        files: fileId,
        ...(tenantId ? { tenantId } : {}),
      }),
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
    return conversation ? file : null;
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
    if (!OFFICE_EXTENSION.test(file.filename)) throw new Error('ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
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
      input.resultFileId.length > 256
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
        $set: {
          resultFileId: input.resultFileId,
          ...(input.complete ? { state: 'saved', savedAt: new Date() } : {}),
        },
      },
    ).exec();
    if (result.modifiedCount === 1) return true;
    return (
      (await Session.exists({
        ...sessionPredicate(input),
        $or: [{ saveReceiptIds: input.receiptId }],
      })) !== null
    );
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
    getActiveOnlyOfficeSession,
    getActiveOnlyOfficeSessionById,
    getOnlyOfficeSessionById,
    getScopedOnlyOfficeSession,
    hasOnlyOfficeSaveReceipt,
    recordOnlyOfficeSaveReceipt,
    revokeOnlyOfficeSession,
  };
}

export type OnlyOfficeSessionMethods = ReturnType<typeof createOnlyOfficeSessionMethods>;
