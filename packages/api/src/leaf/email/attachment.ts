import { createHash } from 'node:crypto';
import type { PrivateEmailSourceDetailResponse } from 'librechat-data-provider';
import type { z } from 'zod';
import type { createPrivateEmailService } from './service';
import type { PrivateEmailSource } from './sourceRef';
import type { PrivateEmailActor } from './private';
import {
  privateEmailSourceAttachmentResponse,
  privateEmailSourceResponse,
  privateEmailSourceSelection,
} from './input';
import { createPrivateEmailSourceReferences } from './sourceRef';
import { RoundcubeSourceStaleError } from './readTransport';

const maxHandles = 3;
const maxHandleBytes = 4096;
type AttachmentFailure = {
  ok: false;
  code:
    | 'EMAIL_SOURCE_DENIED'
    | 'EMAIL_SOURCE_INVALID'
    | 'EMAIL_SOURCE_STALE'
    | 'EMAIL_SOURCE_UNAVAILABLE';
};
type PrivateEmailAttachmentDownload =
  | {
      ok: true;
      data: {
        partId: string;
        filename: string;
        mimeType: string;
        size: number;
        contentBase64: string;
      };
    }
  | AttachmentFailure;
type Snapshot = {
  source: PrivateEmailSource;
  content: { subject: string; from: string; date: string; body: string; bodyTruncated: boolean };
  data: Omit<z.infer<typeof privateEmailSourceResponse>, 'uidValidity'>;
};

type ResolvedSnapshot =
  | { ok: true; snapshot: Snapshot; sourceId: string; sourceRevision: string }
  | AttachmentFailure;
export type PrivateEmailChatResolution =
  | { ok: true; attachments: { ok: true; sourceId: string; content: Snapshot['content'] }[] }
  | AttachmentFailure;
export type PrivateEmailSourceDiagnostic = {
  stage: 'reference_issue' | 'reference_detail' | 'chat_resolution';
  code: AttachmentFailure['code'];
  reason: string;
  /** Field names only; never include identifiers, values, message data, or provider errors. */
  fields?: string[];
};
type Dependencies = {
  key: Buffer;
  read: ReturnType<typeof createPrivateEmailService>;
  /** Receives fixed codes and field names only; never source values or provider errors. */
  diagnostic?: (event: PrivateEmailSourceDiagnostic) => void;
};

const denied: AttachmentFailure = { ok: false, code: 'EMAIL_SOURCE_DENIED' };
const invalid: AttachmentFailure = { ok: false, code: 'EMAIL_SOURCE_INVALID' };
const stale: AttachmentFailure = { ok: false, code: 'EMAIL_SOURCE_STALE' };
const unavailable: AttachmentFailure = { ok: false, code: 'EMAIL_SOURCE_UNAVAILABLE' };

function sameSource(expected: PrivateEmailSource, actual: PrivateEmailSource) {
  return (
    expected.mailboxRevision === actual.mailboxRevision &&
    expected.uidValidity === actual.uidValidity &&
    expected.messageRevision === actual.messageRevision
  );
}

export function createPrivateEmailAttachmentService(deps: Dependencies) {
  const diagnose = (event: Parameters<NonNullable<Dependencies['diagnostic']>>[0]) => {
    try {
      deps.diagnostic?.(event);
    } catch {
      // Diagnostics must not alter source authorization or reads.
    }
  };

  async function snapshot(
    actor: PrivateEmailActor,
    mailboxId: string,
    folder: string,
    uid: string,
    expectedValidity: string,
    stage: 'reference_issue' | 'reference_detail',
  ): Promise<Snapshot | AttachmentFailure> {
    const result = await deps
      .read(actor, mailboxId, { operation: 'source', folder, uid, uidValidity: expectedValidity })
      .catch((error: unknown) => {
        if (error instanceof RoundcubeSourceStaleError) return null;
        diagnose({ stage, code: unavailable.code, reason: 'provider_read_failed' });
        throw error;
      });
    if (!result) {
      diagnose({ stage, code: stale.code, reason: 'uid_validity_changed', fields: ['uidValidity'] });
      return stale;
    }
    if (!result.ok) {
      diagnose({ stage, code: denied.code, reason: 'read_authorization_denied' });
      return denied;
    }

    const scopeFields = [
      ...(result.source.classification !== 'private_personal' ? ['classification'] : []),
      ...(result.source.tenantId !== actor.tenantId ? ['tenantId'] : []),
      ...(result.source.ownerUserId !== actor.userId ? ['ownerUserId'] : []),
      ...(result.source.mailboxId !== mailboxId ? ['mailboxId'] : []),
    ];
    if (scopeFields.length > 0) {
      diagnose({ stage, code: denied.code, reason: 'source_scope_mismatch', fields: scopeFields });
      return denied;
    }

    const parsed = privateEmailSourceResponse.safeParse(result.value);
    if (!parsed.success) {
      const safeFields = new Set([
        'uid', 'subject', 'from', 'to', 'cc', 'date', 'size', 'flags', 'message', 'body',
        'bodyTruncated', 'bodyUnavailable', 'attachments', 'attachmentsTruncated', 'uidValidity',
      ]);
      const fields = [...new Set(parsed.error.issues.flatMap((issue) => issue.path.map(String)))].filter(
        (field) => safeFields.has(field),
      );
      diagnose({ stage, code: unavailable.code, reason: 'provider_response_invalid', fields });
      return unavailable;
    }
    if (parsed.data.message.uid !== uid) {
      diagnose({ stage, code: stale.code, reason: 'message_uid_mismatch', fields: ['message.uid'] });
      return stale;
    }
    if (parsed.data.bodyUnavailable) {
      diagnose({ stage, code: unavailable.code, reason: 'message_body_unavailable', fields: ['bodyUnavailable'] });
      return unavailable;
    }
    const { message, body, bodyTruncated, attachments, attachmentsTruncated, uidValidity } =
      parsed.data;
    if (uidValidity !== expectedValidity) {
      diagnose({ stage, code: stale.code, reason: 'uid_validity_changed', fields: ['uidValidity'] });
      return stale;
    }
    const content = {
      subject: message.subject,
      from: message.from,
      date: message.date,
      body,
      bodyTruncated,
    };
    const messageRevision = createHash('sha256')
      .update(
        JSON.stringify([
          content,
          message.to,
          message.cc,
          message.size,
          attachments,
          attachmentsTruncated,
        ]),
      )
      .digest('hex');
    return {
      source: {
        tenantId: actor.tenantId,
        ownerUserId: actor.userId,
        mailboxId,
        mailboxRevision: result.source.mailboxRevision,
        folder,
        uid,
        uidValidity,
        messageRevision,
      },
      content,
      data: {
        message,
        body,
        bodyTruncated,
        bodyUnavailable: false,
        attachments,
        attachmentsTruncated,
      },
    };
  }

  async function resolveSnapshot(
    actor: PrivateEmailActor,
    handle: string,
    selectedMailboxId?: string,
  ): Promise<ResolvedSnapshot> {
    let verified: Snapshot | undefined;
    const refs = createPrivateEmailSourceReferences({
      key: deps.key,
      maxHandleBytes,
      checkSource: async (owner, source) => {
        if (selectedMailboxId !== undefined && source.mailboxId !== selectedMailboxId)
          return 'denied';
        const current = await snapshot(
          owner,
          source.mailboxId,
          source.folder,
          source.uid,
          source.uidValidity,
          'reference_detail',
        );
        if ('ok' in current) {
          if (current.code === denied.code) return 'denied';
          return current.code === stale.code ? 'stale' : 'unavailable';
        }
        const fields = [
          ...(source.mailboxRevision !== current.source.mailboxRevision ? ['mailboxRevision'] : []),
          ...(source.uidValidity !== current.source.uidValidity ? ['uidValidity'] : []),
          ...(source.messageRevision !== current.source.messageRevision ? ['messageRevision'] : []),
        ];
        if (fields.length > 0) {
          diagnose({ stage: 'reference_detail', code: stale.code, reason: 'signed_source_mismatch', fields });
          return 'stale';
        }
        verified = current;
        return 'allowed';
      },
    });
    const result = await refs.resolve(actor, handle);
    if (!result.ok) return result;
    if (!verified) return unavailable;
    return {
      ok: true,
      snapshot: verified,
      sourceId: result.sourceId,
      sourceRevision: result.sourceRevision,
    };
  }

  return {
    /** Human preview must re-read the exact signed message version, not folder+UID alone. */
    async detail(
      actor: PrivateEmailActor,
      mailboxId: string,
      handle: unknown,
    ): Promise<({ ok: true } & PrivateEmailSourceDetailResponse) | AttachmentFailure> {
      if (actor.surface !== 'human') return denied;
      if (typeof handle !== 'string' || Buffer.byteLength(handle, 'utf8') > maxHandleBytes)
        return invalid;
      const result = await resolveSnapshot(actor, handle, mailboxId);
      if (!result.ok) {
        diagnose({ stage: 'reference_detail', code: result.code, reason: 'reference_resolution_failed' });
        return result;
      }
      return {
        ok: true as const,
        data: result.snapshot.data,
        source: { sourceId: result.sourceId, sourceRevision: result.sourceRevision },
      };
    },
    async downloadAttachment(
      actor: PrivateEmailActor,
      mailboxId: string,
      handle: unknown,
      partId: unknown,
    ): Promise<PrivateEmailAttachmentDownload> {
      if (
        actor.surface !== 'human' ||
        typeof handle !== 'string' ||
        Buffer.byteLength(handle, 'utf8') > maxHandleBytes ||
        typeof partId !== 'string' ||
        !/^(?:[1-9]\d{0,3}(?:\.[1-9]\d{0,3})*|winmail\.[1-9]\d{0,3})$/.test(partId)
      ) {
        return invalid;
      }
      const before = await resolveSnapshot(actor, handle, mailboxId);
      if (!before.ok) return before;
      const expectedAttachment = before.snapshot.data.attachments.find(
        (item) => item.partId === partId,
      );
      if (!expectedAttachment) return denied;
      const result = await deps.read(actor, mailboxId, {
        operation: 'source_attachment',
        folder: before.snapshot.source.folder,
        uid: before.snapshot.source.uid,
        uidValidity: before.snapshot.source.uidValidity,
        partId,
      });
      if (!result.ok) return denied;
      if (
        result.source.classification !== 'private_personal' ||
        result.source.tenantId !== actor.tenantId ||
        result.source.ownerUserId !== actor.userId ||
        result.source.mailboxId !== mailboxId ||
        result.source.mailboxRevision !== before.snapshot.source.mailboxRevision
      ) {
        return denied;
      }
      const downloaded = privateEmailSourceAttachmentResponse.safeParse(result.value);
      if (
        !downloaded.success ||
        downloaded.data.uid !== before.snapshot.source.uid ||
        downloaded.data.uidValidity !== before.snapshot.source.uidValidity ||
        downloaded.data.partId !== partId ||
        downloaded.data.filename !== expectedAttachment.filename ||
        downloaded.data.mimeType !== expectedAttachment.mimeType ||
        (expectedAttachment.size !== null && downloaded.data.size !== expectedAttachment.size)
      ) {
        return stale;
      }
      const bytes = Buffer.from(downloaded.data.contentBase64, 'base64');
      if (
        bytes.length === 0 ||
        bytes.length > 512_000 ||
        bytes.length !== downloaded.data.size ||
        bytes.toString('base64') !== downloaded.data.contentBase64
      ) {
        return unavailable;
      }
      const after = await resolveSnapshot(actor, handle, mailboxId);
      if (!after.ok) return after;
      if (!sameSource(before.snapshot.source, after.snapshot.source)) return stale;
      return {
        ok: true as const,
        data: {
          partId,
          filename: downloaded.data.filename,
          mimeType: downloaded.data.mimeType,
          size: downloaded.data.size,
          contentBase64: downloaded.data.contentBase64,
        },
      };
    },
    /** Re-read and independently reconstruct the provider-backed source identity for Memory. */
    async readForMemory(
      actor: PrivateEmailActor,
      source: PrivateEmailSource,
    ): Promise<{ source: PrivateEmailSource; data: Snapshot['data'] }> {
      if (
        actor.surface !== 'ai' ||
        source.tenantId !== actor.tenantId ||
        source.ownerUserId !== actor.userId
      )
        throw new Error('EMAIL_SOURCE_DENIED');
      const current = await snapshot(
        actor,
        source.mailboxId,
        source.folder,
        source.uid,
        source.uidValidity,
        'reference_detail',
      );
      if (
        'ok' in current ||
        current.source.tenantId !== source.tenantId ||
        current.source.ownerUserId !== source.ownerUserId ||
        current.source.mailboxId !== source.mailboxId ||
        current.source.folder !== source.folder ||
        current.source.uid !== source.uid ||
        !sameSource(source, current.source)
      )
        throw new Error('EMAIL_SOURCE_STALE');
      return { source: current.source, data: current.data };
    },

    async issue(
      actor: PrivateEmailActor,
      mailboxId: string,
      selection: unknown,
    ): Promise<
      | Awaited<ReturnType<ReturnType<typeof createPrivateEmailSourceReferences>['issue']>>
      | AttachmentFailure
    > {
      if (actor.surface !== 'human') return denied;
      const parsed = privateEmailSourceSelection.safeParse(selection);
      if (!parsed.success) return invalid;
      const { folder, uid, uidValidity, mailboxRevision } = parsed.data;
      const current = await snapshot(actor, mailboxId, folder, uid, uidValidity, 'reference_issue');
      if ('ok' in current) {
        diagnose({ stage: 'reference_issue', code: current.code, reason: 'source_snapshot_failed' });
        return current;
      }
      if (mailboxRevision !== undefined && current.source.mailboxRevision !== mailboxRevision) {
        diagnose({ stage: 'reference_issue', code: stale.code, reason: 'mailbox_revision_mismatch', fields: ['mailboxRevision'] });
        return stale;
      }
      const refs = createPrivateEmailSourceReferences({
        key: deps.key,
        maxHandleBytes,
        checkSource: async (owner, source) =>
          owner.userId === current.source.ownerUserId &&
          owner.tenantId === current.source.tenantId &&
          source.mailboxId === current.source.mailboxId &&
          source.folder === current.source.folder &&
          source.uid === current.source.uid &&
          sameSource(source, current.source)
            ? 'allowed'
            : 'denied',
      });
      return refs.issue(actor, current.source);
    },

    async resolveForChat(
      actor: PrivateEmailActor,
      handles: unknown,
      guard: {
        mailboxId: string;
        /** Check the resolved chat and revalidate private scope and USE+READ. */
        canAttach: (actor: PrivateEmailActor) => Promise<boolean>;
        /** Persist private protection and verify Memory exclusion before model input. */
        protectConversation: (actor: PrivateEmailActor) => Promise<boolean>;
      },
    ): Promise<PrivateEmailChatResolution> {
      const diagnoseChat = (reason: string, code: AttachmentFailure['code'], fields?: string[]) =>
        diagnose({ stage: 'chat_resolution', code, reason, ...(fields && { fields }) });
      if (
        !Array.isArray(handles) ||
        handles.length === 0 ||
        handles.length > maxHandles ||
        handles.some(
          (handle) =>
            typeof handle !== 'string' || Buffer.byteLength(handle, 'utf8') > maxHandleBytes,
        ) ||
        new Set(handles).size !== handles.length
      ) {
        diagnoseChat('invalid_selection', invalid.code);
        return invalid;
      }
      const authenticatedReferences = createPrivateEmailSourceReferences({
        key: deps.key,
        maxHandleBytes,
        checkSource: async () => {
          throw new Error('EMAIL_SOURCE_AUTHENTICATION_ONLY');
        },
      });
      if (!handles.every((handle: string) => authenticatedReferences.authenticate(actor, handle))) {
          diagnoseChat('invalid_source_handle', invalid.code);
        return invalid;
      }
      const malformedFields = [
        ...(typeof guard.mailboxId !== 'string' || !guard.mailboxId.trim() || guard.mailboxId.trim() !== guard.mailboxId ? ['mailboxId'] : []),
        ...(actor.surface !== 'ai' ? ['surface'] : []),
        ...(actor.projectId !== null &&
        (typeof actor.projectId !== 'string' || !actor.projectId.trim() || actor.projectId.trim() !== actor.projectId)
          ? ['projectId']
          : []),
        ...(!actor.conversationId ? ['conversationId'] : []),
      ];
      if (malformedFields.length > 0) {
        diagnoseChat('invalid_chat_scope', denied.code, malformedFields);
        return denied;
      }

      let attached = await guard.canAttach(actor);
      if (!attached) {
        diagnoseChat('chat_context_denied', denied.code);
        return denied;
      }
      const protectedConversation = await guard.protectConversation(actor);
      if (!protectedConversation) {
        diagnoseChat('conversation_protection_denied', denied.code);
        return denied;
      }
      attached = await guard.canAttach(actor);
      if (!attached) {
        diagnoseChat('chat_context_changed', denied.code);
        return denied;
      }

      const results = await Promise.all(
        handles.map(async (handle: string) => {
          const result = await resolveSnapshot(actor, handle, guard.mailboxId);
          if (!result.ok) return result;
          return { ok: true as const, sourceId: result.sourceId, content: result.snapshot.content };
        }),
      );
      const failed = results.find((result) => !result.ok);
      if (failed) return failed;
      attached = await guard.canAttach(actor);
      if (!attached) {
        diagnoseChat('chat_context_changed_after_read', denied.code);
        return denied;
      }
      const protectedAfterRead = await guard.protectConversation(actor);
      if (!protectedAfterRead) {
        diagnoseChat('conversation_protection_denied_after_read', denied.code);
        return denied;
      }
      attached = await guard.canAttach(actor);
      if (!attached) {
        diagnoseChat('chat_context_changed_after_protection', denied.code);
        return denied;
      }
      return { ok: true as const, attachments: results.filter((result) => result.ok) };
    },
  };
}
