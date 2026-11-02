import type {
  OwnedNativeUserInstructionInput,
  OwnedNativeUserInstructionReader,
  OwnedNativeUserInstructionResult,
  OwnedNativeInstructionImageInput,
  OwnedNativeInstructionImageReader,
  OwnedNativeInstructionImageResult,
} from 'librechat-data-provider';
import type { Model, Types } from 'mongoose';
import {
  getTenantId,
  getNativeTenantId,
  getUserId,
  SYSTEM_TENANT_ID,
} from '../config/tenantContext';

interface NativeConversation {
  user?: string;
  conversationId: string;
  tenantId?: string;
}
interface NativeMessage extends NativeConversation {
  messageId: string;
  text?: string;
  isCreatedByUser?: boolean;
  unfinished?: boolean;
  error?: boolean;
  isTemporary?: boolean;
  createdAt?: Date;
  subagentTask?: object;
  subagentTriggerProjection?: object;
  privacyRevision?: string;
  files?: unknown;
}
interface NativeFile {
  tenantId?: string;
  user: Types.ObjectId;
  file_id: string;
  type: string;
  source?: string | null;
  filepath: string;
  storageKey?: string;
  storageRegion?: string;
  expiredAt?: Date | null;
}
const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');

/** Explicit native namespace only. Never changes ALS, stamps data, or retries another tenant. */
export function createOwnedNativeUserInstructionResolver<
  Message extends NativeMessage,
  Conversation extends NativeConversation,
>(models: {
  messages: Model<Message>;
  conversations: Model<Conversation>;
}): OwnedNativeUserInstructionReader {
  return {
    async resolveOwnedNativeUserInstruction(
      input: OwnedNativeUserInstructionInput,
    ): Promise<OwnedNativeUserInstructionResult> {
      const nativeTenantId = input.nativeTenantId;
      const activeTenant = getNativeTenantId();
      const activeUser = getUserId();
      if (
        ![input.userId, input.conversationId, input.instructionMessageId].every(validId) ||
        (nativeTenantId !== undefined && !validId(nativeTenantId)) ||
        nativeTenantId === SYSTEM_TENANT_ID ||
        activeTenant === SYSTEM_TENANT_ID ||
        getTenantId() === SYSTEM_TENANT_ID ||
        activeTenant !== nativeTenantId ||
        (activeUser !== undefined && activeUser !== input.userId)
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const scope = {
        tenantId: nativeTenantId === undefined ? { $exists: false } : nativeTenantId,
        user: input.userId,
        conversationId: input.conversationId,
      };
      const [conversations, messages] = await Promise.all([
        models.conversations
          .find(scope)
          .limit(2)
          .select({ tenantId: 1, user: 1, conversationId: 1 })
          .lean<NativeConversation[]>()
          .exec(),
        models.messages
          .find({ ...scope, messageId: input.instructionMessageId })
          .limit(2)
          .select({
            tenantId: 1,
            user: 1,
            conversationId: 1,
            messageId: 1,
            text: 1,
            isCreatedByUser: 1,
            unfinished: 1,
            error: 1,
            isTemporary: 1,
            createdAt: 1,
            subagentTask: 1,
            subagentTriggerProjection: 1,
            privacyRevision: 1,
          })
          .lean<NativeMessage[]>()
          .exec(),
      ]);
      if (
        getNativeTenantId() !== nativeTenantId ||
        getTenantId() === SYSTEM_TENANT_ID ||
        (getUserId() !== undefined && getUserId() !== input.userId)
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (!conversations.length || !messages.length)
        return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
      if (conversations.length !== 1 || messages.length !== 1)
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const conversation = conversations[0],
        message = messages[0];
      const exactScope = (record: NativeConversation): boolean =>
        record.user === input.userId &&
        record.conversationId === input.conversationId &&
        (nativeTenantId === undefined
          ? !Object.prototype.hasOwnProperty.call(record, 'tenantId')
          : record.tenantId === nativeTenantId);
      if (
        !exactScope(conversation) ||
        !exactScope(message) ||
        message.messageId !== input.instructionMessageId ||
        message.isCreatedByUser !== true
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (
        typeof message.text !== 'string' ||
        !message.text.trim() ||
        message.unfinished !== false ||
        message.error !== false ||
        message.isTemporary !== false ||
        message.subagentTask != null ||
        message.subagentTriggerProjection != null ||
        message.privacyRevision != null ||
        !(message.createdAt instanceof Date) ||
        !Number.isFinite(message.createdAt.getTime())
      )
        return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      return {
        ok: true,
        instruction: {
          messageId: message.messageId,
          text: message.text,
          createdAt: message.createdAt.toISOString(),
        },
        nativeScope:
          nativeTenantId === undefined
            ? { kind: 'unscoped', tenantId: null }
            : { kind: 'tenant', tenantId: message.tenantId! },
      };
    },
  };
}

/** Uses models already registered on the injected native Mongo connection. */
export function createOwnedNativeUserInstructionMethods(
  mongoose: typeof import('mongoose'),
): OwnedNativeUserInstructionReader {
  return createOwnedNativeUserInstructionResolver({
    messages: mongoose.model<NativeMessage>('Message'),
    conversations: mongoose.model<NativeConversation>('Conversation'),
  });
}

/** Proves an ID is in the exact persisted instruction and an owned native file record.
 * It does not read or attest file bytes; downstream must authorize storage and bind byte evidence.
 */
export function createOwnedNativeInstructionImageResolver<
  Message extends NativeMessage,
  Conversation extends NativeConversation,
  File extends NativeFile,
>(models: {
  messages: Model<Message>;
  conversations: Model<Conversation>;
  files: Model<File>;
}): OwnedNativeInstructionImageReader {
  const instructions = createOwnedNativeUserInstructionResolver(models);
  return {
    async resolveOwnedNativeInstructionImage(
      input: OwnedNativeInstructionImageInput,
    ): Promise<OwnedNativeInstructionImageResult> {
      if (!validId(input.fileId)) return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const instruction = await instructions.resolveOwnedNativeUserInstruction(input);
      if (!instruction.ok) return instruction;
      const nativeTenantId = input.nativeTenantId;
      const tenantId = nativeTenantId === undefined ? { $exists: false } : nativeTenantId;
      const active = () =>
        getNativeTenantId() === nativeTenantId &&
        getTenantId() !== SYSTEM_TENANT_ID &&
        (getUserId() === undefined || getUserId() === input.userId);
      if (!active()) return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const messages = await models.messages
        .find({
          tenantId,
          user: input.userId,
          conversationId: input.conversationId,
          messageId: input.instructionMessageId,
        })
        .limit(2)
        .select({
          tenantId: 1,
          user: 1,
          conversationId: 1,
          messageId: 1,
          text: 1,
          files: 1,
          isCreatedByUser: 1,
          unfinished: 1,
          error: 1,
          isTemporary: 1,
          createdAt: 1,
          subagentTask: 1,
          subagentTriggerProjection: 1,
          privacyRevision: 1,
        })
        .lean<NativeMessage[]>()
        .exec();
      if (!active()) return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (messages.length !== 1) return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const message = messages[0];
      if (
        message.user !== input.userId ||
        message.conversationId !== input.conversationId ||
        message.messageId !== input.instructionMessageId ||
        (nativeTenantId === undefined
          ? Object.prototype.hasOwnProperty.call(message, 'tenantId')
          : message.tenantId !== nativeTenantId) ||
        message.isCreatedByUser !== true ||
        message.text !== instruction.instruction.text ||
        message.unfinished !== false ||
        message.error !== false ||
        message.isTemporary !== false ||
        message.subagentTask != null ||
        message.subagentTriggerProjection != null ||
        message.privacyRevision != null ||
        !(message.createdAt instanceof Date) ||
        !Number.isFinite(message.createdAt.getTime()) ||
        message.createdAt.toISOString() !== instruction.instruction.createdAt
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (!Array.isArray(message.files))
        return { ok: false, error: { code: 'SOURCE_IMAGE_NOT_FOUND' } };
      const matches = message.files.filter(
        (file: unknown) =>
          file != null &&
          typeof file === 'object' &&
          'file_id' in file &&
          file.file_id === input.fileId,
      );
      if (!matches.length) return { ok: false, error: { code: 'SOURCE_IMAGE_NOT_FOUND' } };
      if (matches.length !== 1) return { ok: false, error: { code: 'SOURCE_IMAGE_INVALID' } };
      const files = await models.files
        .find({
          tenantId,
          user: input.userId,
          file_id: input.fileId,
          $or: [{ expiredAt: null }, { expiredAt: { $gt: new Date() } }],
        })
        .select({
          tenantId: 1,
          user: 1,
          file_id: 1,
          type: 1,
          source: 1,
          filepath: 1,
          storageKey: 1,
          storageRegion: 1,
          expiredAt: 1,
        })
        .limit(2)
        .lean<NativeFile[]>()
        .exec();
      if (!active()) return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (!files.length) return { ok: false, error: { code: 'SOURCE_IMAGE_NOT_FOUND' } };
      // Match the existing native image encoder's default for historical records with no source.
      const source = files[0].source ?? 'local';
      if (
        files.length !== 1 ||
        files[0].user?.toString() !== input.userId ||
        files[0].file_id !== input.fileId ||
        (nativeTenantId === undefined
          ? Object.prototype.hasOwnProperty.call(files[0], 'tenantId')
          : files[0].tenantId !== nativeTenantId) ||
        !/^image\/(jpeg|png|webp|gif)$/.test(files[0].type) ||
        !['local', 's3', 'cloudfront', 'azure_blob', 'firebase'].includes(source) ||
        !validId(files[0].filepath) ||
        (files[0].storageKey !== undefined && !validId(files[0].storageKey)) ||
        (files[0].storageRegion !== undefined && !validId(files[0].storageRegion))
      )
        return { ok: false, error: { code: 'SOURCE_IMAGE_INVALID' } };
      return {
        ok: true,
        image: { fileId: files[0].file_id, mimeType: files[0].type },
        storage: {
          source,
          filepath: files[0].filepath,
          ...(files[0].storageKey !== undefined ? { storageKey: files[0].storageKey } : {}),
          ...(files[0].storageRegion !== undefined
            ? { storageRegion: files[0].storageRegion }
            : {}),
        },
        nativeScope: instruction.nativeScope,
      };
    },
  };
}

export function createOwnedNativeInstructionImageMethods(
  mongoose: typeof import('mongoose'),
): OwnedNativeInstructionImageReader {
  return createOwnedNativeInstructionImageResolver({
    messages: mongoose.model<NativeMessage>('Message'),
    conversations: mongoose.model<NativeConversation>('Conversation'),
    files: mongoose.model<NativeFile>('File'),
  });
}
