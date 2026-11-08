import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import {
  bootstrapWhatsAppSendActor,
  recordWhatsAppSendActor,
  matchesWhatsAppSendActor,
  bootstrapWhatsAppFailedSends,
  hasWhatsAppFailedSendChat,
  listWhatsAppFailedSends,
  dismissWhatsAppFailedSend,
  saveWhatsAppFailedSnapshot,
  insertWhatsAppPreDispatchFailure,
  lockWhatsAppFailedRetry,
  matchesWhatsAppFailedRetryAttachment,
  linkWhatsAppFailedRetry,
  resolveWhatsAppFailedRetry,
} from '@librechat/data-schemas';
import type {
  WhatsAppSendRequest,
  WhatsAppSendResult,
  WhatsAppSendStatus,
  WhatsAppForwardSource,
  WhatsAppForwardPreview,
} from 'librechat-data-provider';
import type { WhatsAppFailedSendScope } from '@librechat/data-schemas';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppSendProvider, WhatsAppSendAcknowledgement } from './sendProvider';
import type { WhatsAppResolvedUpload, WhatsAppSendAuthorize } from './contracts';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { WhatsAppOperationAccess } from './operation';
import type { WhatsAppForwardEvidence } from './forward';
import type { WhatsAppSendAudit } from './sendAudit';
import type { WhatsAppUploads } from './uploads';
import { whatsappApprovalInputSchema, whatsappSendInputSchema } from './sendProvider';
import { bootstrapLegacyUploadFence, whatsappVoiceNeedsConversion } from './uploads';
import { validateWhatsAppForward, readWhatsAppForwardPreview } from './forward';
import { verifyWhatsAppAssistantSource } from './approvalSource';
import { operationOwner, operationSource } from './operation';
import { FoundationError } from '../foundation/types';
import { verifyWhatsAppVoiceArtifact } from './voice';
import { canonicalWhatsAppSource } from './bindings';
import { readWhatsAppGroupSource } from './groups';
import { WhatsAppStore } from './store';

export type { WhatsAppSendAuthorize } from './contracts';
export type {
  WhatsAppSendAudit,
  WhatsAppSendFenceAudit,
  WhatsAppSendOutcomeAudit,
} from './sendAudit';

/** Only thrown where control flow proves this request has not been accepted for dispatch. */
export class WhatsAppSendNotDispatchedError extends FoundationError {
  constructor(
    code: string,
    readonly priorClientRequestId?: string,
  ) {
    super(code);
  }
}

interface SendRow {
  account_id: string;
  client_request_id: string;
  chat_id: string;
  input_hash: string;
  source_account_ref: string;
  state: 'dispatching' | 'uncertain' | 'rejected' | 'sent';
  started_at: Date;
  provider_message_id: string | null;
  acknowledged_at: Date | null;
  provider_history: 'stored' | 'failed' | null;
  error_code: string | null;
}

interface ApprovalRow {
  approval_id: string;
  conversation_id: string;
  assistant_message_id: string;
  text: string;
  recipients: string[];
  work_references: WhatsAppReplyApprovalInput['references'];
}

interface ApprovalHistoryRow {
  account_id: string;
  approval_id: string;
  conversation_id: string;
  assistant_message_id: string;
  recipients: string[];
  created_at: Date;
  cursor_created_at: string;
}

export interface WhatsAppApprovalHistoryPage {
  items: {
    accountId: string;
    approvalId: string;
    conversationId: string;
    assistantMessageId: string;
    recipients: string[];
    createdAt: string;
  }[];
  nextCursor: string | null;
}

interface ApprovalSendRow {
  chat_id: string;
  client_request_id: string;
  state: 'dispatching' | 'uncertain' | 'rejected' | 'sent';
  error_code: string | null;
}

export interface WhatsAppReplyApproval {
  approvalId: string;
  conversationId: string;
  assistantMessageId: string;
  text: string;
  recipients: string[];
  /** User-selected display metadata, not independently verified work facts. */
  references: WhatsAppReplyApprovalInput['references'];
  sends: {
    chatId: string;
    clientRequestId: string;
    status: ApprovalSendRow['state'];
    errorCode?: string;
  }[];
}

export type WhatsAppReplyApprovalInput = z.infer<typeof whatsappApprovalInputSchema>;

function scope(binding: WhatsAppBinding, access?: WhatsAppOperationAccess): string[] {
  if (
    !z.string().uuid().safeParse(binding.accountId).success ||
    typeof binding.storePath !== 'string' ||
    !isAbsolute(binding.storePath) ||
    binding.storePath.includes('\0') ||
    ![binding.tenantId, binding.riverUserId].every(
      (value) =>
        typeof value === 'string' &&
        value.length > 0 &&
        value === value.trim() &&
        !value.includes('\0'),
    )
  )
    throw new FoundationError('WHATSAPP_SEND_BINDING_INVALID');
  return [binding.tenantId, operationOwner(binding, access).riverUserId, binding.accountId];
}

function failedScope(
  binding: WhatsAppBinding,
  chatId: string,
  access?: WhatsAppOperationAccess,
): WhatsAppFailedSendScope {
  const values = scope(binding, access);
  return {
    tenantId: values[0],
    storageOwnerId: values[1],
    accountId: values[2],
    sourceAccountRef: operationSource(binding, access),
    chatId,
    actorUserId: access?.actor.riverUserId ?? null,
  };
}

function result(row: SendRow): WhatsAppSendStatus {
  const common = {
    accountId: row.account_id,
    chatId: row.chat_id,
    clientRequestId: row.client_request_id,
  };
  if (row.state !== 'sent')
    return {
      ...common,
      status:
        row.state === 'dispatching' && Date.now() - row.started_at.getTime() > 150000
          ? 'uncertain'
          : row.state,
      ...(row.error_code === null ? {} : { errorCode: row.error_code }),
    };
  if (!row.provider_message_id || !row.acknowledged_at || !row.provider_history)
    throw new FoundationError('WHATSAPP_SEND_LEDGER_INVALID');
  return {
    ...common,
    status: 'sent',
    providerMessageId: row.provider_message_id,
    acknowledgedAt: row.acknowledged_at.toISOString(),
    providerHistory: row.provider_history,
  };
}

function requestHash(input: WhatsAppSendRequest, stableAttachmentIdentity?: string): string {
  if (!whatsappSendInputSchema.safeParse(input).success)
    throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_INPUT_INVALID');
  if (
    stableAttachmentIdentity !== undefined &&
    (!input.attachment ||
      input.attachment.voice ||
      !/^[a-f0-9]{64}$/.test(stableAttachmentIdentity))
  )
    throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_INPUT_INVALID');
  const fields =
    input.replyTo === undefined && input.mentions === undefined && input.attachment === undefined
      ? [input.chatId, input.text]
      : [
          input.chatId,
          input.text,
          input.replyTo?.messageId ?? null,
          input.replyTo?.senderId ?? null,
          input.mentions ?? null,
          stableAttachmentIdentity ?? input.attachment?.uploadId ?? null,
        ];
  const content =
    input.forward || input.attachment?.voice
      ? [fields, input.forward ?? null, input.attachment?.voice ?? null]
      : fields;
  let identity: unknown = content;
  if (input.approvedReply) identity = [content, input.approvedReply];
  if (input.retryOfRequestId) identity = [content, { retryOfRequestId: input.retryOfRequestId }];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

/** A committed dispatch fence survives crashes and replicas; unknown attempts are never retried. */
export class WhatsAppManualSend {
  constructor(
    private readonly pool: Pool,
    private readonly provider: WhatsAppSendProvider,
    private readonly uploads?: WhatsAppUploads,
  ) {}

  async bootstrap(): Promise<void> {
    await new WhatsAppStore(this.pool).bootstrap();
    await this.uploads?.bootstrap();
    await this.transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('leaf_whatsapp.manual_sends.bootstrap'))",
      );
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_whatsapp.approved_replies (
        tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
        approval_id uuid NOT NULL, conversation_id text NOT NULL, assistant_message_id text NOT NULL,
        text text NOT NULL, recipients text[] NOT NULL, work_references jsonb NOT NULL,
        source_account_ref text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id,river_user_id,account_id,approval_id),
        UNIQUE (tenant_id,river_user_id,account_id,conversation_id,assistant_message_id),
        FOREIGN KEY (tenant_id,river_user_id,account_id) REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE,
        CHECK (length(text)>0 AND cardinality(recipients)>0 AND jsonb_typeof(work_references)='array')
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS approved_replies_owner_conversation_history
        ON leaf_whatsapp.approved_replies
        (tenant_id,river_user_id,conversation_id,created_at DESC,approval_id DESC)`);
      await client.query(`CREATE INDEX IF NOT EXISTS approved_replies_owner_history
        ON leaf_whatsapp.approved_replies
        (tenant_id,river_user_id,created_at DESC,approval_id DESC)`);
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_whatsapp.manual_sends (
        tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
        client_request_id uuid NOT NULL, chat_id text NOT NULL, input_hash text NOT NULL,
        source_account_ref text NOT NULL, forward_source jsonb, voice_source jsonb,
        approved_reply_id uuid, approved_reply_conversation_id text, approved_reply_assistant_message_id text,
        state text NOT NULL CHECK (state IN ('dispatching','uncertain','rejected','sent')),
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        provider_message_id text, acknowledged_at timestamptz,
        provider_history text CHECK (provider_history IN ('stored','failed')), error_code text,
        PRIMARY KEY (tenant_id,river_user_id,account_id,client_request_id),
        FOREIGN KEY (tenant_id,river_user_id,account_id) REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE,
        CHECK ((state='sent' AND provider_message_id IS NOT NULL AND length(provider_message_id)>0 AND acknowledged_at IS NOT NULL AND
          provider_history IS NOT NULL AND error_code IS NULL) OR
          (state<>'sent' AND provider_message_id IS NULL AND acknowledged_at IS NULL AND provider_history IS NULL))
      )`);
      await bootstrapWhatsAppSendActor(client);
      await bootstrapLegacyUploadFence(client);
      await bootstrapWhatsAppFailedSends(client);
      const columns = await client.query(
        `SELECT 1 FROM pg_attribute WHERE attrelid='leaf_whatsapp.manual_sends'::regclass
         AND attname='forward_source' AND NOT attisdropped`,
      );
      if (columns.rowCount !== 1)
        await client.query(
          'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN forward_source jsonb',
        );
      const voiceColumns = await client.query(
        `SELECT 1 FROM pg_attribute WHERE attrelid='leaf_whatsapp.manual_sends'::regclass
         AND attname='voice_source' AND NOT attisdropped`,
      );
      if (voiceColumns.rowCount !== 1)
        await client.query('ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN voice_source jsonb');
      await client.query(
        'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS approved_reply_conversation_id text',
      );
      await client.query(
        'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS approved_reply_id uuid',
      );
      await client.query(
        'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS approved_reply_assistant_message_id text',
      );
      // A unique index is the cross-process claim. PostgreSQL waits for a concurrent
      // uncommitted claim before deciding whether a second insert may proceed.
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS manual_sends_approved_reply_once
        ON leaf_whatsapp.manual_sends
        (tenant_id,river_user_id,account_id,chat_id,
         approved_reply_conversation_id,approved_reply_assistant_message_id)
        WHERE approved_reply_conversation_id IS NOT NULL`);
    });
  }

  async registerApproval(
    binding: WhatsAppBinding,
    input: WhatsAppReplyApprovalInput,
    authorize: WhatsAppSendAuthorize,
  ): Promise<WhatsAppReplyApproval> {
    const values = scope(binding);
    if (!whatsappApprovalInputSchema.safeParse(input).success)
      throw new FoundationError('WHATSAPP_APPROVAL_INPUT_INVALID');
    const approvalId = randomUUID();
    return this.transaction(async (client) => {
      await authorize(client);
      await verifyWhatsAppAssistantSource(binding, input.conversationId, input.assistantMessageId);
      const chats = await client.query<{ chat_id: string }>(
        `SELECT c.chat_id FROM leaf_whatsapp.chats c JOIN leaf_whatsapp.accounts a
         USING (tenant_id,river_user_id,account_id)
         WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3
         AND c.chat_id=ANY($4::text[]) AND a.source_account_ref=$5 FOR SHARE OF c,a`,
        [...values, input.recipients, binding.storePath],
      );
      if (chats.rowCount !== input.recipients.length)
        throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
      await authorize(client);
      const created = await client.query<ApprovalRow>(
        `INSERT INTO leaf_whatsapp.approved_replies
         (tenant_id,river_user_id,account_id,approval_id,conversation_id,assistant_message_id,
          text,recipients,work_references,source_account_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9::jsonb,$10)
         ON CONFLICT DO NOTHING
         RETURNING approval_id,conversation_id,assistant_message_id,text,recipients,work_references`,
        [
          ...values,
          approvalId,
          input.conversationId,
          input.assistantMessageId,
          input.text,
          input.recipients,
          JSON.stringify(input.references),
          binding.storePath,
        ],
      );
      if (created.rowCount !== 1) throw new FoundationError('WHATSAPP_APPROVAL_ALREADY_EXISTS');
      return this.approvalResult(created.rows[0], []);
    });
  }

  async approval(
    binding: WhatsAppBinding,
    identity: Pick<WhatsAppReplyApprovalInput, 'conversationId' | 'assistantMessageId'>,
    authorize: WhatsAppSendAuthorize,
  ): Promise<WhatsAppReplyApproval> {
    const values = scope(binding);
    return this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query<ApprovalRow>(
        `SELECT approval_id,conversation_id,assistant_message_id,text,recipients,work_references
         FROM leaf_whatsapp.approved_replies
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
         AND conversation_id=$4 AND assistant_message_id=$5 AND source_account_ref=$6`,
        [...values, identity.conversationId, identity.assistantMessageId, binding.storePath],
      );
      if (rows.rowCount !== 1) throw new FoundationError('WHATSAPP_APPROVAL_NOT_FOUND');
      const sends = await client.query<ApprovalSendRow>(
        `SELECT chat_id,client_request_id,
          CASE WHEN state='dispatching' AND started_at < clock_timestamp() - interval '150 seconds'
            THEN 'uncertain' ELSE state END AS state,error_code
         FROM leaf_whatsapp.manual_sends
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND approved_reply_id=$4
         ORDER BY started_at,client_request_id`,
        [...values, rows.rows[0].approval_id],
      );
      await authorize(client);
      return this.approvalResult(rows.rows[0], sends.rows);
    });
  }

  async approvalHistory(
    owner: WhatsAppOwner,
    conversationId: string | undefined,
    cursor: string | undefined,
    authorize: WhatsAppSendAuthorize,
  ): Promise<WhatsAppApprovalHistoryPage> {
    if (!owner.tenantId?.trim() || !owner.riverUserId?.trim())
      throw new FoundationError('SESSION_INVALID');
    let before: { createdAt: string; approvalId: string } | undefined;
    if (cursor !== undefined) {
      try {
        if (cursor.length > 256) throw new Error('cursor too long');
        const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        if (!parsed || typeof parsed !== 'object') throw new Error('invalid cursor');
        const value = parsed as Record<string, unknown>;
        if (
          typeof value.createdAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt) ||
          !Number.isFinite(Date.parse(value.createdAt)) ||
          typeof value.approvalId !== 'string' ||
          !z.string().uuid().safeParse(value.approvalId).success
        )
          throw new Error('invalid cursor');
        before = { createdAt: value.createdAt, approvalId: value.approvalId };
      } catch {
        throw new FoundationError('WHATSAPP_APPROVAL_INPUT_INVALID');
      }
    }
    return this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query<ApprovalHistoryRow>(
        `SELECT r.account_id,r.approval_id,r.conversation_id,r.assistant_message_id,
                r.recipients,r.created_at,
                to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
         FROM leaf_whatsapp.approved_replies r
         JOIN leaf_whatsapp.accounts a
           ON a.tenant_id=r.tenant_id AND a.river_user_id=r.river_user_id
          AND a.account_id=r.account_id AND a.source_account_ref=r.source_account_ref
         WHERE r.tenant_id=$1 AND r.river_user_id=$2
           AND ($3::text IS NULL OR r.conversation_id=$3)
           AND ($4::timestamptz IS NULL OR
                (r.created_at,r.approval_id)<($4::timestamptz,$5::uuid))
         ORDER BY r.created_at DESC,r.approval_id DESC LIMIT 26`,
        [
          owner.tenantId,
          owner.riverUserId,
          conversationId ?? null,
          before?.createdAt ?? null,
          before?.approvalId ?? null,
        ],
      );
      await authorize(client);
      const items = rows.rows.slice(0, 25).map((row) => ({
        accountId: row.account_id,
        approvalId: row.approval_id,
        conversationId: row.conversation_id,
        assistantMessageId: row.assistant_message_id,
        recipients: row.recipients,
        createdAt: row.created_at.toISOString(),
      }));
      const last = rows.rows[24];
      return {
        items,
        nextCursor:
          rows.rows.length > 25 && last
            ? Buffer.from(
                JSON.stringify({ createdAt: last.cursor_created_at, approvalId: last.approval_id }),
              ).toString('base64url')
            : null,
      };
    });
  }

  private approvalResult(row: ApprovalRow, sends: ApprovalSendRow[]): WhatsAppReplyApproval {
    return {
      approvalId: row.approval_id,
      conversationId: row.conversation_id,
      assistantMessageId: row.assistant_message_id,
      text: row.text,
      recipients: row.recipients,
      references: whatsappApprovalInputSchema.shape.references.parse(row.work_references),
      sends: sends.map((send) => ({
        chatId: send.chat_id,
        clientRequestId: send.client_request_id,
        status: send.state,
        ...(send.error_code === null ? {} : { errorCode: send.error_code }),
      })),
    };
  }

  private async verifyApproval(
    client: PoolClient,
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
  ): Promise<void> {
    if (!input.approvedReply) return;
    const rows = await client.query<ApprovalRow>(
      `SELECT approval_id,conversation_id,assistant_message_id,text,recipients
       FROM leaf_whatsapp.approved_replies
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND approval_id=$4
         AND source_account_ref=$5 FOR SHARE`,
      [...scope(binding), input.approvedReply.approvalId, binding.storePath],
    );
    const approval = rows.rows[0];
    if (
      rows.rowCount !== 1 ||
      approval.conversation_id !== input.approvedReply.conversationId ||
      approval.assistant_message_id !== input.approvedReply.assistantMessageId ||
      approval.text !== input.text ||
      !approval.recipients.includes(input.chatId)
    )
      throw new WhatsAppSendNotDispatchedError('WHATSAPP_APPROVAL_MISMATCH');
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const value = await run(client);
      try {
        await client.query('COMMIT');
      } catch {
        throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
      }
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
        throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async status(
    binding: WhatsAppBinding,
    id: string,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<WhatsAppSendStatus> {
    const values = scope(binding, access);
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
    return this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query<SendRow>(
        `SELECT * FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2
          AND account_id=$3 AND client_request_id=$4 AND source_account_ref=$5`,
        [...values, id, operationSource(binding, access)],
      );
      if (rows.rows.length !== 1) throw new FoundationError('WHATSAPP_SEND_NOT_FOUND');
      if (
        access?.gui &&
        !(await matchesWhatsAppSendActor(client, {
          tenantId: binding.tenantId,
          storageOwnerId: binding.riverUserId,
          accountId: binding.accountId,
          clientRequestId: id,
          actorUserId: access.actor.riverUserId,
        }))
      )
        throw new FoundationError('WHATSAPP_SEND_NOT_FOUND');
      const value = result(rows.rows[0]);
      await authorize(client);
      return value;
    });
  }

  private async authorizeFailedChat(
    client: PoolClient,
    binding: WhatsAppBinding,
    chatId: string,
    access?: WhatsAppOperationAccess,
  ): Promise<void> {
    if (access) {
      await access.assertChat(client, chatId);
      return;
    }
    if (!(await hasWhatsAppFailedSendChat(client, failedScope(binding, chatId, access))))
      throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
  }

  async failedSends(
    binding: WhatsAppBinding,
    chatId: string,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
    cursor?: string,
  ): Promise<{
    items: {
      clientRequestId: string;
      chatId: string;
      text: string;
      hasAttachment: boolean;
      retryPending: boolean;
      voice?: true;
      attachmentFilename?: string;
      attachmentRetryUnavailable?: true;
      forward?: WhatsAppForwardSource;
      replyTo?: WhatsAppSendRequest['replyTo'];
      mentions?: string[];
      rejectedAt: string;
    }[];
    nextCursor: string | null;
  }> {
    const failureScope = failedScope(binding, chatId, access);
    if (cursor !== undefined && !z.string().uuid().safeParse(cursor).success)
      throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
    return this.transaction(async (client) => {
      await authorize(client);
      await this.authorizeFailedChat(client, binding, chatId, access);
      const rows = await listWhatsAppFailedSends(client, failureScope, cursor ?? null);
      const page = rows.slice(0, 100);
      const items = page.map((row) => {
        const snapshot = z
          .object({
            text: z.string().max(65536),
            hasAttachment: z.boolean(),
            voice: z.literal(true).optional(),
            attachmentSha256: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
            attachmentFilename: z.string().min(1).max(255).optional(),
            forward: z
              .object({
                chatId: z.string().min(1).max(256),
                messageId: z.string().min(1).max(256),
                confirmed: z.literal(true),
                previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
              })
              .strict()
              .optional(),
            replyTo: z
              .object({
                messageId: z.string().min(1).max(256),
                senderId: z.string().min(1).max(256).optional(),
              })
              .strict()
              .optional(),
            mentions: z.array(z.string().min(1).max(256)).max(256).optional(),
          })
          .strict()
          .parse(row.rejected_snapshot);
        return {
          clientRequestId: row.client_request_id,
          chatId: row.chat_id,
          text: snapshot.text,
          hasAttachment: snapshot.hasAttachment,
          retryPending: row.retry_pending,
          ...(snapshot.hasAttachment && !snapshot.attachmentSha256
            ? { attachmentRetryUnavailable: true as const }
            : {}),
          ...(snapshot.voice ? { voice: true as const } : {}),
          ...(snapshot.attachmentFilename
            ? { attachmentFilename: snapshot.attachmentFilename }
            : {}),
          ...(snapshot.forward ? { forward: snapshot.forward } : {}),
          ...(snapshot.replyTo ? { replyTo: snapshot.replyTo } : {}),
          ...(snapshot.mentions ? { mentions: snapshot.mentions } : {}),
          rejectedAt: row.rejected_at.toISOString(),
        };
      });
      await authorize(client);
      return {
        items,
        nextCursor: rows.length > 100 ? page[page.length - 1].client_request_id : null,
      };
    });
  }

  async dismissFailedSend(
    binding: WhatsAppBinding,
    chatId: string,
    id: string,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<{ success: true }> {
    const failureScope = failedScope(binding, chatId, access);
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
    return this.transaction(async (client) => {
      await authorize(client);
      await this.authorizeFailedChat(client, binding, chatId, access);
      const updated = await dismissWhatsAppFailedSend(client, failureScope, id);
      if (!updated) throw new FoundationError('WHATSAPP_SEND_NOT_FOUND');
      await authorize(client);
      return { success: true };
    });
  }

  async preview(
    binding: WhatsAppBinding,
    source: Pick<WhatsAppForwardSource, 'chatId' | 'messageId'>,
    authorize: WhatsAppSendAuthorize,
  ): Promise<WhatsAppForwardPreview> {
    scope(binding);
    return this.transaction(async (client) => {
      await authorize(client);
      const preview = await readWhatsAppForwardPreview(client, binding, source);
      await authorize(client);
      return preview;
    });
  }

  async send(
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
    authorize: WhatsAppSendAuthorize,
    assertReady: (binding: WhatsAppBinding) => Promise<void>,
    audit?: WhatsAppSendAudit,
    access?: WhatsAppOperationAccess,
    stableAttachmentIdentity?: string,
  ): Promise<WhatsAppSendResult> {
    const values = scope(binding, access);
    const hash = requestHash(input, stableAttachmentIdentity);
    if (
      access &&
      (input.attachment?.voice ||
        input.forward ||
        input.approvedReply ||
        input.replyTo ||
        input.mentions?.length)
    )
      throw new WhatsAppSendNotDispatchedError('WHATSAPP_COMPANY_SEND_OPTION_UNSUPPORTED');
    let resolvedInput = input;
    let attachment: WhatsAppResolvedUpload | undefined;
    let forward: WhatsAppForwardEvidence | undefined;
    let replay: WhatsAppSendResult | { preDispatchRejected: string } | undefined;
    let newRequestConfirmed = false;
    try {
      replay = await this.transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          JSON.stringify(['manual-send', ...values, input.clientRequestId]),
        ]);
        await authorize(client);
        await this.verifyApproval(client, binding, input);
        const previous = await this.readReplay(client, binding, input, hash, authorize, access);
        if (previous) return previous;
        newRequestConfirmed = true;
        if (access) await access.assertChat(client, input.chatId);
        else {
          const chat = await client.query<{ chat_id: string }>(
            `SELECT c.chat_id FROM leaf_whatsapp.chats c JOIN leaf_whatsapp.accounts a
          USING (tenant_id,river_user_id,account_id)
          WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4
            AND a.source_account_ref=$5 FOR SHARE OF c,a`,
            [...values, input.chatId, binding.storePath],
          );
          if (chat.rows.length !== 1)
            throw new WhatsAppSendNotDispatchedError('WHATSAPP_CHAT_NOT_FOUND');
        }
        if (input.retryOfRequestId) {
          const retryState = await lockWhatsAppFailedRetry(
            client,
            failedScope(binding, input.chatId, access),
            input.retryOfRequestId,
            {
              text: input.text,
              hasAttachment: !!input.attachment,
              ...(input.attachment?.voice ? { voice: true as const } : {}),
              ...(input.forward ? { forward: input.forward } : {}),
              ...(input.replyTo ? { replyTo: input.replyTo } : {}),
              ...(input.mentions ? { mentions: input.mentions } : {}),
            },
          );
          if (retryState !== 'available')
            throw new WhatsAppSendNotDispatchedError('WHATSAPP_FAILED_RETRY_UNAVAILABLE');
        }
        await client.query('SAVEPOINT whatsapp_validate_send');
        try {
          if (input.attachment && !this.uploads)
            throw new WhatsAppSendNotDispatchedError('WHATSAPP_UPLOAD_CONFIG_INVALID');
          try {
            resolvedInput = await this.validateOptions(client, binding, input);
            if (input.forward)
              forward = await validateWhatsAppForward(client, binding, input.forward);
          } catch (error) {
            // This classification is only before the durable dispatch fence; unknown failures stay locked.
            if (
              error instanceof FoundationError &&
              [
                'WHATSAPP_GROUP_ID_INVALID',
                'WHATSAPP_GROUP_NOT_FOUND',
                'WHATSAPP_GROUP_SOURCE_INVALID',
                'WHATSAPP_SOURCE_UNAVAILABLE',
                'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
                'WHATSAPP_SOURCE_READ_FAILED',
                'WHATSAPP_SOURCE_OWNERSHIP_INVALID',
                'WHATSAPP_FORWARD_NOT_FOUND',
                'WHATSAPP_FORWARD_SOURCE_INVALID',
                'WHATSAPP_FORWARD_SOURCE_CHANGED',
                'WHATSAPP_FORWARD_TYPE_UNSUPPORTED',
                'WHATSAPP_FORWARD_MEDIA_INVALID',
                'WHATSAPP_INVALID_SOURCE_BATCH',
                'WHATSAPP_SEND_INPUT_INVALID',
              ].includes(error.code)
            )
              throw new WhatsAppSendNotDispatchedError(error.code);
            throw error;
          }
          if (input.attachment && this.uploads) {
            try {
              attachment = await this.uploads.resolve(
                client,
                binding,
                input.attachment.uploadId,
                input.chatId,
                input.clientRequestId,
                true,
                input.attachment.voice === true,
                access,
              );
            } catch (error) {
              // Only known validation failures here prove there is no committed dispatch fence.
              if (
                error instanceof FoundationError &&
                [
                  'WHATSAPP_UPLOAD_NOT_FOUND',
                  'WHATSAPP_UPLOAD_CHANGED',
                  'WHATSAPP_UPLOAD_INPUT_INVALID',
                  'WHATSAPP_UPLOAD_BYTES_INVALID',
                  'WHATSAPP_UPLOAD_TYPE_UNSUPPORTED',
                  'WHATSAPP_UPLOAD_PATH_UNSAFE',
                  'WHATSAPP_UPLOAD_ROOT_UNSAFE',
                  'WHATSAPP_UPLOAD_CONFIG_INVALID',
                  'WHATSAPP_VOICE_TYPE_UNSUPPORTED',
                  'WHATSAPP_VOICE_BYTES_INVALID',
                ].includes(error.code)
              )
                throw new WhatsAppSendNotDispatchedError(error.code);
              throw error;
            }
          }
          if (
            input.retryOfRequestId &&
            attachment &&
            !(await matchesWhatsAppFailedRetryAttachment(
              client,
              failedScope(binding, input.chatId, access),
              input.retryOfRequestId,
              attachment.sha256,
            ))
          )
            throw new WhatsAppSendNotDispatchedError('WHATSAPP_FAILED_RETRY_UNAVAILABLE');
        } catch (error) {
          if (
            !(error instanceof WhatsAppSendNotDispatchedError) ||
            input.retryOfRequestId ||
            input.approvedReply
          )
            throw error;
          await client.query('ROLLBACK TO SAVEPOINT whatsapp_validate_send');
          await authorize(client);
          await insertWhatsAppPreDispatchFailure(
            client,
            failedScope(binding, input.chatId, access),
            {
              clientRequestId: input.clientRequestId,
              inputHash: hash,
              errorCode: error.code,
              snapshot: {
                text: input.text,
                hasAttachment: !!input.attachment,
                ...(input.attachment?.voice ? { voice: true as const } : {}),
                ...(input.forward ? { forward: input.forward } : {}),
                ...(attachment
                  ? { attachmentSha256: attachment.sha256, attachmentFilename: attachment.filename }
                  : {}),
                ...(input.replyTo ? { replyTo: input.replyTo } : {}),
                ...(input.mentions ? { mentions: input.mentions } : {}),
              },
            },
          );
          await authorize(client);
          return { preDispatchRejected: error.code };
        }
        await client.query('RELEASE SAVEPOINT whatsapp_validate_send');
        let attachmentIdentity = attachment?.sha256;
        if (attachment?.mediaType === 'image')
          attachmentIdentity = createHash('sha256')
            .update(JSON.stringify([attachment.mimeType, attachment.byteLength, attachment.sha256]))
            .digest('hex');
        const contentInput = input.retryOfRequestId
          ? { ...input, retryOfRequestId: undefined }
          : input;
        let contentHash = input.retryOfRequestId ? requestHash(contentInput) : hash;
        if (attachmentIdentity && !input.attachment?.voice)
          contentHash = requestHash(contentInput, attachmentIdentity);
        const legacyHashes = [hash, contentHash];
        if (attachment && !input.attachment?.voice) {
          const priorUploads = await client.query<{ upload_id: string }>(
            `SELECT upload_id FROM leaf_whatsapp.uploads
             WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
               AND chat_id=$4 AND sha256=$5 AND state='bound'
             UNION
             SELECT legacy_upload_id AS upload_id FROM leaf_whatsapp.manual_sends
             WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
               AND chat_id=$4 AND legacy_upload_sha256=$5 AND legacy_upload_id IS NOT NULL
               AND state IN ('dispatching','uncertain')`,
            [...values, input.chatId, attachment.sha256],
          );
          for (const row of priorUploads.rows) {
            legacyHashes.push(
              requestHash({
                ...contentInput,
                attachment: { ...contentInput.attachment!, uploadId: row.upload_id },
              }),
            );
          }
        }
        await authorize(client);
        if (!input.approvedReply) {
          if (input.forward)
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
              JSON.stringify([
                'manual-send-forward',
                ...values,
                input.chatId,
                input.forward.chatId,
                input.forward.messageId,
              ]),
            ]);
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
            JSON.stringify(['manual-send-content', ...values, contentHash]),
          ]);
          const unresolvedDuplicate = await client.query<{
            client_request_id: string;
            actor_user_id: string | null;
          }>(
            `SELECT client_request_id,actor_user_id FROM leaf_whatsapp.manual_sends
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
             AND chat_id=$4 AND (content_hash=$5 OR input_hash=ANY($7::text[])
               OR ($8::text IS NOT NULL AND forward_source->>'chatId'=$8
                 AND forward_source->>'messageId'=$9)) AND client_request_id<>$6
             AND state IN ('uncertain','dispatching')
           LIMIT 1`,
            [
              ...values,
              input.chatId,
              contentHash,
              input.clientRequestId,
              legacyHashes,
              input.forward?.chatId ?? null,
              input.forward?.messageId ?? null,
            ],
          );
          if (unresolvedDuplicate.rowCount)
            throw new WhatsAppSendNotDispatchedError(
              'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
              !access?.gui || unresolvedDuplicate.rows[0].actor_user_id === access.actor.riverUserId
                ? unresolvedDuplicate.rows[0].client_request_id
                : undefined,
            );
        }
        const claim = await client.query<{ started_at: Date }>(
          `INSERT INTO leaf_whatsapp.manual_sends
        (tenant_id,river_user_id,account_id,client_request_id,chat_id,input_hash,source_account_ref,
         forward_source,approved_reply_id,approved_reply_conversation_id,
         approved_reply_assistant_message_id,content_hash,state)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'dispatching')
        ${input.approvedReply ? 'ON CONFLICT DO NOTHING' : ''} RETURNING started_at`,
          [
            ...values,
            input.clientRequestId,
            input.chatId,
            hash,
            operationSource(binding, access),
            forward === undefined ? null : JSON.stringify(forward),
            input.approvedReply?.approvalId ?? null,
            input.approvedReply?.conversationId ?? null,
            input.approvedReply?.assistantMessageId ?? null,
            contentHash,
          ],
        );
        if (input.approvedReply && claim.rowCount !== 1)
          throw new FoundationError('WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED');
        if (claim.rowCount !== 1) throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
        if (access)
          await recordWhatsAppSendActor(client, {
            tenantId: binding.tenantId,
            storageOwnerId: binding.riverUserId,
            accountId: binding.accountId,
            clientRequestId: input.clientRequestId,
            actorUserId: access.actor.riverUserId,
          });
        if (
          input.retryOfRequestId &&
          !(await linkWhatsAppFailedRetry(
            client,
            failedScope(binding, input.chatId, access),
            input.retryOfRequestId,
            input.clientRequestId,
          ))
        )
          throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
        if (audit)
          await audit.onFence(client, {
            clientRequestId: input.clientRequestId,
            chatId: input.chatId,
            startedAt: claim.rows[0].started_at.toISOString(),
          });
        return undefined;
      });
    } catch (error) {
      if (error instanceof WhatsAppSendNotDispatchedError) throw error;
      if (
        !newRequestConfirmed ||
        (error instanceof FoundationError &&
          ['WHATSAPP_SEND_APPROVED_REPLY_ALREADY_CLAIMED', 'WHATSAPP_SEND_LEDGER_FAILED'].includes(
            error.code,
          ))
      )
        throw error;
      const code =
        error instanceof FoundationError && /^[A-Z][A-Z0-9_]+$/.test(error.code)
          ? error.code
          : 'WHATSAPP_SEND_PRE_DISPATCH_FAILED';
      throw new WhatsAppSendNotDispatchedError(code);
    }
    if (replay && 'preDispatchRejected' in replay)
      throw new WhatsAppSendNotDispatchedError(replay.preDispatchRejected);
    if (replay) {
      if (input.attachment && this.uploads) {
        try {
          await this.uploads.cancel(binding, input.attachment.uploadId, authorize, false, access);
        } catch (error) {
          // The durable replay proves the send result; an expired fresh ticket is already clean.
          if (
            !(
              error instanceof FoundationError &&
              ['WHATSAPP_UPLOAD_BOUND', 'WHATSAPP_UPLOAD_NOT_FOUND'].includes(error.code)
            )
          )
            throw error;
        }
      }
      return replay;
    }
    let dispatched = false;
    let acknowledgement: WhatsAppSendAcknowledgement;
    try {
      await assertReady(binding);
      acknowledgement = await this.provider.send(
        binding,
        resolvedInput,
        async (voiceArtifact) => {
          await assertReady(binding);
          await this.transaction(async (client) => {
            await authorize(client);
            if (access) await access.assertChat(client, input.chatId);
            else {
              const current = await client.query(
                `SELECT c.chat_id FROM leaf_whatsapp.chats c
            JOIN leaf_whatsapp.accounts a USING (tenant_id,river_user_id,account_id)
            WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4
              AND a.source_account_ref=$5 FOR SHARE OF c,a`,
                [...values, input.chatId, binding.storePath],
              );
              if (current.rowCount !== 1) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
            }
            if (input.attachment && this.uploads) {
              const currentUpload = await this.uploads.resolve(
                client,
                binding,
                input.attachment.uploadId,
                input.chatId,
                input.clientRequestId,
                false,
                input.attachment.voice === true,
                access,
              );
              if (JSON.stringify(currentUpload) !== JSON.stringify(attachment))
                throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
              if (input.attachment.voice && whatsappVoiceNeedsConversion(currentUpload)) {
                if (
                  !voiceArtifact ||
                  voiceArtifact.tenantId !== binding.tenantId ||
                  voiceArtifact.riverUserId !== binding.riverUserId ||
                  voiceArtifact.accountId !== binding.accountId ||
                  voiceArtifact.uploadId !== currentUpload.uploadId ||
                  voiceArtifact.clientRequestId !== input.clientRequestId ||
                  voiceArtifact.stagingRoot !== currentUpload.stagingRoot ||
                  voiceArtifact.sourceSha256 !== currentUpload.sha256 ||
                  voiceArtifact.sourceByteLength !== currentUpload.byteLength ||
                  !/^[a-f0-9]{64}$/.test(voiceArtifact.encoderSha256)
                )
                  throw new FoundationError('WHATSAPP_VOICE_DERIVATION_INVALID');
                await verifyWhatsAppVoiceArtifact(voiceArtifact);
                const proof = {
                  uploadId: currentUpload.uploadId,
                  sourceSha256: currentUpload.sha256,
                  sourceByteLength: currentUpload.byteLength,
                  sourceMimeType: currentUpload.mimeType,
                  derivedSha256: voiceArtifact.sha256,
                  derivedByteLength: voiceArtifact.byteLength,
                  derivedMimeType: voiceArtifact.mimeType,
                  encoderSha256: voiceArtifact.encoderSha256,
                };
                const update = await client.query(
                  `UPDATE leaf_whatsapp.manual_sends SET voice_source=$5::jsonb
                   WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4
                   AND state='dispatching' AND voice_source IS NULL`,
                  [...values, input.clientRequestId, JSON.stringify(proof)],
                );
                if (update.rowCount !== 1) throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
              } else if (voiceArtifact !== undefined)
                throw new FoundationError('WHATSAPP_VOICE_DERIVATION_INVALID');
            }
            if (!input.attachment && voiceArtifact !== undefined)
              throw new FoundationError('WHATSAPP_VOICE_DERIVATION_INVALID');
            if (input.forward) {
              const currentForward = await validateWhatsAppForward(client, binding, input.forward);
              if (JSON.stringify(currentForward) !== JSON.stringify(forward))
                throw new FoundationError('WHATSAPP_FORWARD_SOURCE_CHANGED');
            }
            const verified = await this.validateOptions(client, binding, input);
            if (JSON.stringify(verified) !== JSON.stringify(resolvedInput))
              throw new FoundationError('WHATSAPP_REPLY_SOURCE_CHANGED');
            await authorize(client);
          });
          // Stop can complete while the final ledger authorization is awaiting.
          // Recheck the scoped receiver immediately before entering native dispatch.
          await assertReady(binding);
          dispatched = true;
        },
        attachment,
      );
      if (!dispatched) throw new FoundationError('WHATSAPP_SEND_AUTHORIZATION_FAILED');
      if (
        acknowledgement.to !== input.chatId ||
        !acknowledgement.id ||
        !['stored', 'failed'].includes(acknowledgement.providerHistory)
      )
        throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
    } catch (error) {
      let code = 'WHATSAPP_SEND_REJECTED';
      if (error instanceof FoundationError) code = error.code;
      if (dispatched) code = 'WHATSAPP_SEND_UNCERTAIN';
      const voiceFailure =
        error instanceof FoundationError && error.code.startsWith('WHATSAPP_VOICE_')
          ? error.code
          : null;
      try {
        await this.transaction(async (client) => {
          const update = await client.query<SendRow & { recorded_at: Date }>(
            `UPDATE leaf_whatsapp.manual_sends
        SET state=$5,error_code=$6,voice_source=CASE WHEN $7::text IS NULL OR voice_source IS NULL
          THEN voice_source ELSE voice_source || jsonb_build_object('failureCode',$7::text) END
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
        AND client_request_id=$4 AND state='dispatching' RETURNING *,clock_timestamp() AS recorded_at`,
            [
              ...values,
              input.clientRequestId,
              dispatched ? 'uncertain' : 'rejected',
              code,
              voiceFailure,
            ],
          );
          if (update.rowCount !== 1) throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
          if (!dispatched && !input.approvedReply && !input.retryOfRequestId) {
            const saved = await saveWhatsAppFailedSnapshot(
              client,
              failedScope(binding, input.chatId, access),
              input.clientRequestId,
              {
                text: input.text,
                hasAttachment: !!input.attachment,
                ...(input.attachment?.voice ? { voice: true as const } : {}),
                ...(input.forward ? { forward: input.forward } : {}),
                ...(attachment
                  ? { attachmentSha256: attachment.sha256, attachmentFilename: attachment.filename }
                  : {}),
                ...(input.replyTo ? { replyTo: input.replyTo } : {}),
                ...(input.mentions ? { mentions: input.mentions } : {}),
              },
            );
            if (!saved) throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
          }
          if (audit)
            await audit.onOutcome(client, {
              state: dispatched ? 'uncertain' : 'rejected',
              clientRequestId: input.clientRequestId,
              chatId: input.chatId,
              errorCode: code,
              recordedAt: update.rows[0].recorded_at.toISOString(),
            });
        });
      } catch {
        throw new FoundationError(
          dispatched ? 'WHATSAPP_SEND_UNCERTAIN' : 'WHATSAPP_SEND_LEDGER_FAILED',
        );
      }
      throw new FoundationError(code);
    }
    try {
      await this.transaction(async (client) => {
        const update = await client.query<SendRow & { recorded_at: Date }>(
          `UPDATE leaf_whatsapp.manual_sends
        SET state='sent',provider_message_id=$5,acknowledged_at=clock_timestamp(),provider_history=$6
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4
          AND state='dispatching' RETURNING *,clock_timestamp() AS recorded_at`,
          [...values, input.clientRequestId, acknowledgement.id, acknowledgement.providerHistory],
        );
        if (update.rowCount !== 1) throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
        const row = update.rows[0];
        if (
          input.retryOfRequestId &&
          !(await resolveWhatsAppFailedRetry(
            client,
            failedScope(binding, input.chatId, access),
            input.retryOfRequestId,
            input.clientRequestId,
          ))
        )
          throw new FoundationError('WHATSAPP_SEND_LEDGER_FAILED');
        if (audit)
          await audit.onOutcome(client, {
            state: 'sent',
            clientRequestId: row.client_request_id,
            chatId: row.chat_id,
            providerMessageId: row.provider_message_id ?? undefined,
            acknowledgedAt: row.acknowledged_at?.toISOString(),
            providerHistory: row.provider_history ?? undefined,
            recordedAt: row.recorded_at.toISOString(),
          });
      });
    } catch {
      throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
    }
    try {
      const sent = await this.status(binding, input.clientRequestId, authorize, access);
      if (sent.status !== 'sent') throw new FoundationError('WHATSAPP_SEND_LEDGER_INVALID');
      return sent;
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID') throw error;
      throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
    }
  }

  /** Read an exact durable receipt before pausing a receiver; never dispatch or invent a receipt. */
  async replay(
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
    stableAttachmentIdentity?: string,
  ): Promise<WhatsAppSendResult | undefined> {
    const values = scope(binding, access);
    const hash = requestHash(input, stableAttachmentIdentity);
    return this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['manual-send', ...values, input.clientRequestId]),
      ]);
      await authorize(client);
      await this.verifyApproval(client, binding, input);
      return this.readReplay(client, binding, input, hash, authorize, access);
    });
  }

  private async readReplay(
    client: PoolClient,
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
    hash: string,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<WhatsAppSendResult | undefined> {
    const values = scope(binding, access);
    const previous = await client.query<SendRow>(
      `SELECT * FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2
       AND account_id=$3 AND client_request_id=$4`,
      [...values, input.clientRequestId],
    );
    if (previous.rows.length === 0) return undefined;
    if (previous.rows.length !== 1) throw new FoundationError('WHATSAPP_SEND_LEDGER_INVALID');
    const row = previous.rows[0];
    if (
      access?.gui &&
      !(await matchesWhatsAppSendActor(client, {
        tenantId: binding.tenantId,
        storageOwnerId: binding.riverUserId,
        accountId: binding.accountId,
        clientRequestId: input.clientRequestId,
        actorUserId: access.actor.riverUserId,
      }))
    )
      throw new FoundationError('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
    if (access) await access.assertChat(client, input.chatId);
    else {
      const source = await client.query<{ source_account_ref: string }>(
        'SELECT source_account_ref FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        values,
      );
      if (source.rows[0]?.source_account_ref !== binding.storePath)
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    if (
      row.input_hash !== hash ||
      row.chat_id !== input.chatId ||
      row.source_account_ref !== operationSource(binding, access)
    )
      throw new FoundationError('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
    const value = result(row);
    await authorize(client);
    if (value.status === 'sent') return value;
    if (value.status === 'dispatching') throw new FoundationError('WHATSAPP_SEND_IN_PROGRESS');
    if (value.status === 'uncertain') throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
    throw new FoundationError('WHATSAPP_SEND_REJECTED');
  }

  private async validateOptions(
    client: PoolClient,
    binding: WhatsAppBinding,
    input: WhatsAppSendRequest,
  ): Promise<WhatsAppSendRequest> {
    if (!input.replyTo && !input.mentions?.length) return input;
    const sourcePath = canonicalWhatsAppSource(binding);
    const account = await client.query(
      `SELECT account_id FROM leaf_whatsapp.accounts
      WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
        AND canonical_source_ref=$5 FOR SHARE`,
      [...scope(binding), binding.storePath, sourcePath],
    );
    if (account.rowCount !== 1)
      throw new WhatsAppSendNotDispatchedError('WHATSAPP_SOURCE_OWNERSHIP_INVALID');
    if (input.mentions?.length) {
      const group = readWhatsAppGroupSource(sourcePath, input.chatId);
      const members = new Set(group.participants.map((member) => member.id));
      if (input.mentions.some((jid) => !members.has(jid)))
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_MENTION_NOT_MEMBER');
      const visible = new Set(
        Array.from(
          input.text.matchAll(/(?:^|[^\p{L}\p{N}_@])@(\d+)(?![\p{L}\p{N}_])/gu),
          (match) => match[1],
        ),
      );
      if (input.mentions.some((jid) => !visible.has(jid.split('@')[0])))
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_MENTION_TEXT_MISSING');
    }
    if (!input.replyTo) return input;
    const mirror = await client.query<{ sender_id: string | null }>(
      `SELECT payload->>'senderId' AS sender_id
      FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
        AND chat_id=$4 AND message_id=$5 AND NOT removed FOR SHARE`,
      [...scope(binding), input.chatId, input.replyTo.messageId],
    );
    if (mirror.rowCount !== 1) throw new WhatsAppSendNotDispatchedError('WHATSAPP_REPLY_NOT_FOUND');
    const database = new DatabaseSync(sourcePath, { readOnly: true });
    let senderId: string;
    try {
      database.exec('PRAGMA busy_timeout=250; BEGIN');
      const columns = new Set(
        database
          .prepare('PRAGMA table_info(messages)')
          .all()
          .map((row) => row.name),
      );
      if (!['chat_jid', 'msg_id', 'sender_jid', 'deleted_at'].every((key) => columns.has(key)))
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
      const retained = columns.has('payload_purged_at') ? 'AND m.payload_purged_at IS NULL' : '';
      const rows = database
        .prepare(
          `SELECT sender_jid FROM messages m WHERE chat_jid=? AND msg_id=?
        AND deleted_at IS NULL ${retained} AND NOT EXISTS (SELECT 1 FROM message_payload_purges p
          WHERE p.chat_jid=m.chat_jid AND p.msg_id=m.msg_id)`,
        )
        .all(input.chatId, input.replyTo.messageId);
      const parsed = z
        .array(z.object({ sender_jid: z.string().regex(/^\d+@(?:s\.whatsapp\.net|lid)$/) }))
        .length(1)
        .safeParse(rows);
      if (!parsed.success)
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_REPLY_SOURCE_INVALID');
      senderId = parsed.data[0].sender_jid;
      if (
        mirror.rows[0].sender_id !== senderId ||
        (input.replyTo.senderId !== undefined && input.replyTo.senderId !== senderId)
      )
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_REPLY_SENDER_MISMATCH');
      database.exec('COMMIT');
    } catch (error) {
      if (error instanceof FoundationError) throw error;
      throw new WhatsAppSendNotDispatchedError('WHATSAPP_REPLY_SOURCE_INVALID');
    } finally {
      database.close();
    }
    return { ...input, replyTo: { messageId: input.replyTo.messageId, senderId } };
  }
}
