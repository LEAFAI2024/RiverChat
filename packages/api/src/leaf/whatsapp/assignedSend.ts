import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import type { WhatsAppSendResult } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppCompanyLine } from '../whatsapp-company-lines/types';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import type { WhatsAppPhotoEvidence } from './photoEvidence';
import type { WhatsAppSendAudit } from './sendAudit';
import type { WhatsAppManualSend } from './send';
import type { WhatsAppUploads } from './uploads';
import { WHATSAPP_UPLOAD_MAX_BYTES } from './uploadSecurity';
import { WhatsAppSendNotDispatchedError } from './send';
import { FoundationError } from '../foundation/types';

export interface AssignedCompanyLineAction {
  actor: WhatsAppOwner;
  groupId: string;
  accountId: string;
  chatId: string;
  text: string;
  photo?: { bytes: Buffer; filename: string; mimeType: string; byteLength: number; sha256: string };
  /** Verified action-plan evidence used only to read an already completed send receipt. */
  photoReplayEvidence?: WhatsAppPhotoEvidence;
  clientRequestId: string;
  audit: WhatsAppSendAudit;
  /** Re-check the authenticated actor's current bridge, role and exact Group write authority. */
  authorizeWrite: (client: PoolClient) => Promise<void>;
}

interface AssignedSendDependencies {
  pool: Pool;
  service: WhatsAppManualSend;
  uploads?: WhatsAppUploads;
  initialize: () => Promise<void>;
  resolveBindings: (client: PoolClient) => Promise<WhatsAppBinding[]>;
  groupLineIds: (actor: WhatsAppOwner, groupId: string, client: PoolClient) => Promise<string[]>;
  assignedLines: (
    actor: WhatsAppOwner,
    client: PoolClient,
  ) => Promise<readonly { line: WhatsAppCompanyLine }[]>;
  /** A verified private line may send text only; it is not tied to a Project assignment. */
  resolvePrivateBinding?: (
    actor: WhatsAppOwner,
    accountId: string,
    client: PoolClient,
  ) => Promise<WhatsAppBinding | undefined>;
  receivingEnabled: (tenantId: string, lineId: string, client: PoolClient) => Promise<boolean>;
  assertReady: (binding: WhatsAppBinding, actor: WhatsAppOwner) => Promise<void>;
}
interface Assignment {
  lineId: string;
  generation: number;
  binding: WhatsAppBinding;
}
/** `sent` is the native engine acceptance receipt, not recipient delivery or read confirmation. */
export type AssignedCompanyLineSender = (
  input: AssignedCompanyLineAction,
) => Promise<WhatsAppSendResult>;

function photoIdentity(
  evidence: Pick<WhatsAppPhotoEvidence, 'mimeType' | 'byteLength' | 'sha256'> &
    Partial<Pick<WhatsAppPhotoEvidence, 'fileId'>>,
): string {
  if (
    (evidence.fileId !== undefined &&
      (typeof evidence.fileId !== 'string' ||
        !evidence.fileId ||
        evidence.fileId.length > 256 ||
        evidence.fileId !== evidence.fileId.trim() ||
        evidence.fileId.includes('\0'))) ||
    !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(evidence.mimeType) ||
    !Number.isSafeInteger(evidence.byteLength) ||
    evidence.byteLength < 1 ||
    evidence.byteLength > WHATSAPP_UPLOAD_MAX_BYTES ||
    !/^[a-f0-9]{64}$/.test(evidence.sha256)
  )
    throw new FoundationError('WHATSAPP_PHOTO_INPUT_INVALID');
  return createHash('sha256')
    .update(JSON.stringify([evidence.mimeType, evidence.byteLength, evidence.sha256]))
    .digest('hex');
}

/** Authenticated actor authority is independent of the engine account's durable storage owner. */
export function createAssignedCompanyLineSender(
  options: AssignedSendDependencies,
): AssignedCompanyLineSender {
  return async (input) => {
    const actor = Object.freeze({
      tenantId: input.actor.tenantId,
      riverUserId: input.actor.riverUserId,
    });
    const {
      groupId,
      accountId,
      chatId,
      text,
      clientRequestId,
      audit,
      authorizeWrite,
      photo,
      photoReplayEvidence,
    } = input;
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      ![actor.tenantId, actor.riverUserId].every(
        (value) =>
          typeof value === 'string' &&
          value.length > 0 &&
          value === value.trim() &&
          !value.includes('\0'),
      ) ||
      typeof authorizeWrite !== 'function' ||
      typeof audit?.onFence !== 'function' ||
      typeof audit?.onOutcome !== 'function'
    )
      throw new FoundationError('WHATSAPP_SEND_AUTHORIZATION_FAILED');
    if (photo && photoReplayEvidence) throw new FoundationError('WHATSAPP_PHOTO_INPUT_INVALID');

    const resolvePrivateBinding = options.resolvePrivateBinding;
    if (resolvePrivateBinding) {
      const client = await options.pool.connect();
      let privateBinding: WhatsAppBinding | undefined;
      try {
        await authorizeWrite(client);
        privateBinding = await resolvePrivateBinding(actor, accountId, client);
      } finally {
        client.release();
      }
      if (privateBinding) {
        const originalPrivateBinding = privateBinding;
        if (
          originalPrivateBinding.tenantId !== actor.tenantId ||
          originalPrivateBinding.riverUserId !== actor.riverUserId ||
          originalPrivateBinding.accountId !== accountId ||
          originalPrivateBinding.privateLine !== true ||
          originalPrivateBinding.companyLine === true
        )
          throw new WhatsAppSendNotDispatchedError('WHATSAPP_ACCOUNT_NOT_FOUND');
        if (photo || photoReplayEvidence)
          throw new WhatsAppSendNotDispatchedError('WHATSAPP_PHOTO_COMPANY_LINE_REQUIRED');
        try {
          await options.initialize();
        } catch (error) {
          throw new WhatsAppSendNotDispatchedError(
            error instanceof FoundationError ? error.code : 'WHATSAPP_SEND_PREPARATION_FAILED',
          );
        }
        const authorize = async (currentClient: PoolClient) => {
          await authorizeWrite(currentClient);
          const current = await resolvePrivateBinding(actor, accountId, currentClient);
          if (
            !current ||
            current.tenantId !== originalPrivateBinding.tenantId ||
            current.riverUserId !== originalPrivateBinding.riverUserId ||
            current.accountId !== originalPrivateBinding.accountId ||
            current.storePath !== originalPrivateBinding.storePath ||
            current.privateLine !== true ||
            current.companyLine === true
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        };
        const assertReady = async (current: WhatsAppBinding) => {
          await options.assertReady({ ...current, riverUserId: actor.riverUserId }, actor);
        };
        return options.service.send(
          originalPrivateBinding,
          { clientRequestId, chatId, text },
          authorize,
          assertReady,
          audit,
        );
      }
    }

    let original: Assignment | undefined;
    const resolve = async (client: PoolClient): Promise<Assignment> => {
      await authorizeWrite(client);
      // These reads share the sender's transaction client; pg does not support concurrent queries on it.
      const groupLines = await options.groupLineIds(actor, groupId, client);
      const assigned = await options.assignedLines(actor, client);
      const bindings = await options.resolveBindings(client);
      const allowed = new Set(groupLines);
      const matches = assigned.filter(
        ({ line }) =>
          line.tenantId === actor.tenantId &&
          allowed.has(line.lineId) &&
          line.lifecycle === 'active' &&
          line.phoneIdentity?.evidence.providerAccountReference === accountId,
      );
      if (matches.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const line = matches[0].line;
      if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
      if (!(await options.receivingEnabled(actor.tenantId, line.lineId, client)))
        throw new FoundationError('WHATSAPP_COMPANY_RECEIVING_DISABLED');
      const candidates = bindings.filter(
        (binding) => binding.tenantId === actor.tenantId && binding.accountId === accountId,
      );
      if (candidates.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const found = {
        lineId: line.lineId,
        generation: line.identityGeneration,
        binding: { ...candidates[0] },
      };
      if (
        original &&
        (original.lineId !== found.lineId ||
          original.generation !== found.generation ||
          original.binding.riverUserId !== found.binding.riverUserId ||
          original.binding.storePath !== found.binding.storePath)
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return found;
    };
    const current = async (): Promise<Assignment> => {
      const client = await options.pool.connect();
      try {
        return await resolve(client);
      } finally {
        client.release();
      }
    };
    try {
      original = await current();
      await options.initialize();
    } catch (error) {
      throw new WhatsAppSendNotDispatchedError(
        error instanceof FoundationError ? error.code : 'WHATSAPP_SEND_PREPARATION_FAILED',
      );
    }
    const assignment = original;
    if (!assignment) throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_PREPARATION_FAILED');
    const authorize = async (client: PoolClient) => {
      await resolve(client);
    };
    let uploadId: string | undefined;
    let stableAttachmentIdentity: string | undefined;
    const cleanupReceipt = async () => {
      if (!uploadId || !options.uploads) return;
      try {
        await options.uploads.cancel(assignment.binding, uploadId, authorize);
      } catch {
        // A bound dispatch is retained for idempotent replay; unbound tickets have TTL cleanup.
      }
    };
    if (photoReplayEvidence) {
      const replay = await options.service.replay(
        assignment.binding,
        {
          clientRequestId,
          chatId,
          text,
          // replay() reads only the durable receipt and never resolves this placeholder ticket.
          attachment: { uploadId: clientRequestId },
        },
        authorize,
        undefined,
        photoIdentity(photoReplayEvidence),
      );
      if (!replay) throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_RECEIPT_NOT_FOUND');
      return replay;
    }
    try {
      if (photo) {
        if (
          !options.uploads ||
          !Buffer.isBuffer(photo.bytes) ||
          photo.bytes.byteLength !== photo.byteLength ||
          photo.byteLength < 1 ||
          photo.byteLength > WHATSAPP_UPLOAD_MAX_BYTES ||
          !/^[a-f0-9]{64}$/.test(photo.sha256)
        )
          throw new FoundationError('WHATSAPP_PHOTO_INPUT_INVALID');
        uploadId = await options.uploads.begin(assignment.binding, authorize);
        const received = await options.uploads.receive(uploadId, Readable.from([photo.bytes]));
        if (received !== photo.byteLength) throw new FoundationError('WHATSAPP_PHOTO_CHANGED');
        const receipt = await options.uploads.finish(
          assignment.binding,
          uploadId,
          chatId,
          photo.filename,
          authorize,
        );
        if (
          receipt.uploadId !== uploadId ||
          receipt.chatId !== chatId ||
          receipt.filename !== photo.filename ||
          receipt.mimeType !== photo.mimeType ||
          receipt.byteLength !== photo.byteLength ||
          receipt.sha256 !== photo.sha256
        )
          throw new FoundationError('WHATSAPP_PHOTO_CHANGED');
        stableAttachmentIdentity = photoIdentity({
          mimeType: receipt.mimeType,
          byteLength: receipt.byteLength,
          sha256: receipt.sha256,
        });
      }
    } catch (error) {
      await cleanupReceipt();
      throw new WhatsAppSendNotDispatchedError(
        error instanceof FoundationError ? error.code : 'WHATSAPP_PHOTO_UPLOAD_FAILED',
      );
    }
    let attachment: { uploadId: string } | undefined;
    if (photo) {
      if (!uploadId) throw new WhatsAppSendNotDispatchedError('WHATSAPP_PHOTO_UPLOAD_FAILED');
      attachment = { uploadId };
    }
    try {
      return await options.service.send(
        assignment.binding,
        { clientRequestId, chatId, text, ...(attachment ? { attachment } : {}) },
        authorize,
        async (binding) => {
          await current();
          await options.assertReady(binding, actor);
        },
        audit,
        undefined,
        stableAttachmentIdentity,
      );
    } catch (error) {
      await cleanupReceipt();
      throw error;
    }
  };
}
