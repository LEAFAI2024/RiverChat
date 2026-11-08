import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { QueryKeys, request } from 'librechat-data-provider';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type {
  WhatsAppSendRequest,
  WhatsAppSendStatus,
  WhatsAppUploadResult,
  WhatsAppForwardPreview,
  WhatsAppForwardSource,
  WhatsAppFailedSend,
} from '../../../../packages/data-provider/src/whatsappSend';
import type {
  WhatsAppMessage,
  WhatsAppPage,
} from '../../../../packages/data-provider/src/whatsapp';
import type { WhatsAppTimelineEntry } from './whatsapp';
import type { LeafSessionLifetime } from './session';
import {
  whatsappAcknowledgedMessagesQueryKey,
  whatsappMessagesQueryKey,
  whatsappTimelineQueryKey,
} from './whatsapp';
import {
  useWhatsAppOwnerScope,
  whatsappAccountUrl,
  whatsappConnectionQueryKey,
} from './whatsappConnection';
import { whatsappUploadProofKey } from './whatsappUpload';
import { whatsappMessageSchema } from './whatsappGroup';
import { isLeafSessionCurrent } from './session';

const previewFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const forwardPreviewSchema: z.ZodType<WhatsAppForwardPreview> = z
  .object({
    accountId: z.string().min(1),
    message: whatsappMessageSchema,
    previewFingerprint: previewFingerprintSchema,
  })
  .strict();

export function useWhatsAppForwardPreview(
  userId: string,
  accountId: string,
  chatId: string,
  messageId: string,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const identity = JSON.stringify([userId, scope.session.generation, accountId, chatId, messageId]);
  const lifetime = useMemo<{
    identity: string;
    retired: boolean;
    blocked?: boolean;
    controller?: AbortController;
    verified?: WhatsAppForwardPreview;
  }>(() => ({ identity, retired: false }), [identity]);
  const current = useRef(lifetime);
  current.current = lifetime;
  const check = () => {
    scope.check();
    if (current.current !== lifetime || lifetime.retired)
      throw new Error('WHATSAPP_FORWARD_PREVIEW_RETIRED');
  };
  const mutation = useMutation<WhatsAppForwardPreview, Error, AbortController>(
    async (controller) => {
      const checkRead = () => {
        check();
        if (controller !== lifetime.controller || controller.signal.aborted)
          throw new Error('WHATSAPP_FORWARD_PREVIEW_RETIRED');
      };
      checkRead();
      if (!accountId.trim() || !chatId.trim() || !messageId.trim())
        throw new Error('WHATSAPP_FORWARD_SOURCE_INVALID');
      const response = await request.get(
        `${whatsappAccountUrl(accountId)}/forward-preview?chatId=${encodeURIComponent(chatId)}&messageId=${encodeURIComponent(messageId)}`,
        { signal: controller.signal },
      );
      checkRead();
      const preview = forwardPreviewSchema.parse(response);
      if (
        preview.accountId !== accountId ||
        preview.message.chatId !== chatId ||
        preview.message.id !== messageId
      )
        throw new Error('WHATSAPP_FORWARD_PREVIEW_RESPONSE_INVALID');
      lifetime.verified = preview;
      return preview;
    },
    { retry: false },
  );
  const { mutate, reset } = mutation;
  const retire = useCallback(() => {
    lifetime.retired = true;
    lifetime.verified = undefined;
    lifetime.controller?.abort();
  }, [lifetime]);
  const read = lifetime.controller;
  const block = useCallback(
    (fingerprint: string) => {
      if (lifetime.controller === read && lifetime.verified?.previewFingerprint === fingerprint)
        lifetime.blocked = true;
    },
    [lifetime, read],
  );
  useEffect(() => {
    lifetime.retired = false;
    reset();
    if (scope.active) {
      lifetime.controller = new AbortController();
      mutate(lifetime.controller);
    }
    return retire;
  }, [lifetime, scope.active, mutate, reset, retire]);
  const data =
    scope.active && !lifetime.retired && mutation.data === lifetime.verified
      ? lifetime.verified
      : undefined;
  return {
    data,
    isLoading: mutation.isLoading,
    error: mutation.error,
    retire,
    retry: () => {
      check();
      lifetime.verified = undefined;
      lifetime.blocked = false;
      lifetime.controller?.abort();
      lifetime.controller = new AbortController();
      reset();
      mutate(lifetime.controller);
    },
    block,
    source: (): WhatsAppForwardSource => {
      check();
      if (!data || lifetime.verified !== data || lifetime.blocked)
        throw new Error('WHATSAPP_FORWARD_PREVIEW_REQUIRED');
      return { chatId, messageId, confirmed: true, previewFingerprint: data.previewFingerprint };
    },
  };
}

const identity = {
  accountId: z.string().min(1),
  chatId: z.string().min(1),
  clientRequestId: z.string().uuid(),
};
const retryProof = z
  .object({
    success: z.literal(false),
    write_allowed: z.literal(false),
    retry_allowed: z.literal(true),
    error_code: z.enum([
      'ORIGIN_REJECTED',
      'WHATSAPP_SEND_INPUT_INVALID',
      'WHATSAPP_CONNECTION_NOT_READY',
      'WHATSAPP_CONNECTION_UNAVAILABLE',
      'WHATSAPP_CONNECTION_STOPPED',
      'WHATSAPP_SEND_NOT_CONNECTED',
      'WHATSAPP_SEND_REJECTED',
      'WHATSAPP_CHAT_NOT_FOUND',
      'WHATSAPP_SOURCE_OWNERSHIP_INVALID',
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
      'WHATSAPP_GROUP_ID_INVALID',
      'WHATSAPP_GROUP_NOT_FOUND',
      'WHATSAPP_GROUP_SOURCE_INVALID',
      'WHATSAPP_SOURCE_UNAVAILABLE',
      'WHATSAPP_SOURCE_READ_FAILED',
      'WHATSAPP_REPLY_NOT_FOUND',
      'WHATSAPP_REPLY_SOURCE_INVALID',
      'WHATSAPP_REPLY_SENDER_MISMATCH',
      'WHATSAPP_MENTION_NOT_MEMBER',
      'WHATSAPP_MENTION_TEXT_MISSING',
      'WHATSAPP_UPLOAD_NOT_FOUND',
      'WHATSAPP_UPLOAD_CHANGED',
      'WHATSAPP_UPLOAD_INPUT_INVALID',
      'WHATSAPP_UPLOAD_BYTES_INVALID',
      'WHATSAPP_UPLOAD_TYPE_UNSUPPORTED',
      'WHATSAPP_UPLOAD_PATH_UNSAFE',
      'WHATSAPP_UPLOAD_ROOT_UNSAFE',
      'WHATSAPP_UPLOAD_CONFIG_INVALID',
      'WHATSAPP_FORWARD_NOT_FOUND',
      'WHATSAPP_FORWARD_SOURCE_INVALID',
      'WHATSAPP_FORWARD_SOURCE_CHANGED',
      'WHATSAPP_FORWARD_TYPE_UNSUPPORTED',
      'WHATSAPP_FORWARD_MEDIA_INVALID',
      'WHATSAPP_VOICE_TYPE_UNSUPPORTED',
      'WHATSAPP_VOICE_BYTES_INVALID',
    ]),
    manual_review_required: z.literal(false).optional(),
  })
  .strict();
const duplicateProof = z
  .object({
    success: z.literal(false),
    write_allowed: z.literal(false),
    error_code: z.literal('WHATSAPP_SEND_DUPLICATE_UNCERTAIN'),
    manual_review_required: z.literal(true),
    client_request_id: z.string().uuid().optional(),
  })
  .strict();
const unavailableRetryProof = z
  .object({
    success: z.literal(false),
    write_allowed: z.literal(false),
    not_dispatched: z.literal(true),
    error_code: z.literal('WHATSAPP_FAILED_RETRY_UNAVAILABLE'),
    manual_review_required: z.literal(false),
  })
  .strict();
const sendStatus = z.discriminatedUnion('status', [
  z
    .object({
      ...identity,
      status: z.literal('sent'),
      providerMessageId: z.string().min(1),
      acknowledgedAt: z.string().datetime({ offset: true }),
      providerHistory: z.enum(['stored', 'failed']),
    })
    .strict(),
  z
    .object({
      ...identity,
      status: z.literal('dispatching'),
      errorCode: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...identity,
      status: z.literal('uncertain'),
      errorCode: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({ ...identity, status: z.literal('rejected'), errorCode: z.string().min(1).optional() })
    .strict(),
]);

const archiveSyncResult = z
  .object({
    captured: z.number().int().nonnegative().safe(),
    reconciled: z.number().int().nonnegative().safe(),
    sourceCursor: z.number().int().nonnegative().safe(),
    source: z.literal('local_wacli_store'),
  })
  .strict();

function shouldRetryArchiveSync(error: unknown, failureCount: number): boolean {
  if (!isAxiosError<{ error_code?: string }>(error)) return false;
  if (
    failureCount < 4 &&
    error.response?.status === 409 &&
    error.response.data?.error_code === 'WHATSAPP_SYNC_RUNNING'
  )
    return true;
  return failureCount === 0 && (error.response === undefined || error.response.status >= 500);
}

function isMessageMissingFromArchive(error: unknown): boolean {
  return (
    isAxiosError<{ error_code?: string }>(error) &&
    error.response?.status === 404 &&
    error.response.data?.error_code === 'WHATSAPP_MESSAGE_NOT_FOUND'
  );
}

async function refreshWhatsAppArchive(
  accountId: string,
  chatId: string,
  providerMessageId: string,
  check: () => void,
): Promise<void> {
  let failureCount = 0;
  for (;;) {
    try {
      const result = await request.post(`${whatsappAccountUrl(accountId)}/sync`, {});
      check();
      archiveSyncResult.parse(result);
      const message = whatsappMessageSchema.parse(
        await request.get(
          `${whatsappAccountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(providerMessageId)}`,
        ),
      );
      check();
      if (message.id !== providerMessageId || message.chatId !== chatId || !message.fromMe)
        throw new Error('WHATSAPP_CAPTURE_MISMATCH');
      return;
    } catch (error) {
      check();
      if (
        !(isMessageMissingFromArchive(error) && failureCount < 4) &&
        !shouldRetryArchiveSync(error, failureCount)
      )
        throw error;
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, Math.min(500 * 2 ** failureCount, 4000));
      });
      check();
      failureCount += 1;
    }
  }
}

type AttachmentProof = Pick<WhatsAppUploadResult, 'sha256' | 'byteLength'>;
type AttachmentDisplay = Pick<
  WhatsAppUploadResult,
  'uploadId' | 'chatId' | 'filename' | 'mimeType'
>;
type SendAttempt = WhatsAppSendRequest & {
  attachmentProof?: AttachmentProof;
  attachmentDisplay?: AttachmentDisplay;
};
type UncertainAttempt = {
  input: SendAttempt;
};
type RejectedAttempt = {
  input: SendAttempt;
  rejectedAt: string;
  retryRequestId?: string;
};
type SendLedger = {
  requestIds: string[];
  archiveRequestIds: string[];
  reviewedRequestIds: string[];
  legacyRequestIds: string[];
  errorCode?: string;
};
type SendRecoveryInput = Pick<WhatsAppSendRequest, 'chatId' | 'clientRequestId'>;
type WhatsAppArchiveFailure = Pick<
  Extract<WhatsAppSendStatus, { status: 'sent' }>,
  'clientRequestId' | 'providerMessageId'
>;

function addAcknowledgedMessage(
  current: WhatsAppMessage[] | undefined,
  message: WhatsAppMessage,
): WhatsAppMessage[] {
  if (current?.some((item) => item.id === message.id)) return current;
  return [...(current ?? []), message];
}

function optimisticMessageType(mimeType: string, input: SendAttempt): string {
  if (input.attachment?.voice) return 'audio';
  if (mimeType === 'image/gif') return 'gif';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return input.text.trim() ? 'document' : 'audio';
  return 'document';
}

function acknowledgedMessage(
  input: SendAttempt | undefined,
  result: WhatsAppSendStatus & { status: 'sent' },
  queryClient: QueryClient,
  userId: string,
  generation: number,
  accountId: string,
): WhatsAppMessage | undefined {
  if (!input) return undefined;
  if (input.forward) {
    const cached = queryClient
      .getQueryData<InfiniteData<WhatsAppPage<WhatsAppMessage>>>(
        whatsappMessagesQueryKey(userId, generation, accountId, input.forward.chatId),
      )
      ?.pages.flatMap((page) => page.items)
      .find((message) => message.id === input.forward?.messageId);
    const timeline = queryClient.getQueryData<InfiniteData<WhatsAppPage<WhatsAppTimelineEntry>>>(
      whatsappTimelineQueryKey(userId, generation, accountId, input.forward.chatId),
    );
    const sourceMessage =
      cached ??
      timeline?.pages
        .flatMap((page) =>
          page.items.flatMap((entry) => (entry.kind === 'message' ? [entry.message] : [])),
        )
        .find((message) => message.id === input.forward?.messageId);
    if (!sourceMessage) return undefined;
    return whatsappMessageSchema.parse({
      ...sourceMessage,
      id: result.providerMessageId,
      chatId: result.chatId,
      timestamp: result.acknowledgedAt,
      fromMe: true,
      forwarded: true,
    });
  }

  const message: WhatsAppMessage = {
    id: result.providerMessageId,
    chatId: result.chatId,
    timestamp: result.acknowledgedAt,
    fromMe: true,
  };
  if (input.text) message.text = input.text;
  if (input.replyTo) message.replyTo = input.replyTo;
  if (input.attachment) {
    const upload =
      input.attachmentDisplay?.uploadId === input.attachment.uploadId &&
      input.attachmentDisplay.chatId === input.chatId
        ? input.attachmentDisplay
        : queryClient.getQueryData<WhatsAppUploadResult>(
            whatsappUploadProofKey(
              ['leaf-whatsapp', userId, generation, accountId],
              input.chatId,
              input.attachment.uploadId,
            ),
          );
    if (upload?.uploadId === input.attachment.uploadId && upload.chatId === input.chatId) {
      message.media = {
        type: optimisticMessageType(upload.mimeType, input),
        mimeType: upload.mimeType,
        filename: upload.filename,
        ...(input.text ? { caption: input.text } : {}),
      };
    }
  }
  if (!message.text && !message.media) return undefined;
  return whatsappMessageSchema.parse(message);
}

const sendLedgerSchema = z
  .object({ version: z.literal(1), requestIds: z.array(z.string().uuid()) })
  .strict();
const sendLedgerRequestStatusSchema = z.enum([
  'pending',
  'archive_pending',
  'resolved',
  'reviewed',
]);

function sendLedgerKey(userId: string, accountId: string, chatId: string): string {
  return `leaf:whatsapp:send-ledger:v1:${[userId, accountId, chatId]
    .map(encodeURIComponent)
    .join(':')}`;
}

function sendLedgerRequestKey(ledgerKey: string, clientRequestId: string): string {
  return `${ledgerKey}:request:${clientRequestId}`;
}

function readSendLedger(userId: string, accountId: string, chatId: string): SendLedger {
  try {
    if (typeof window === 'undefined')
      return {
        requestIds: [],
        archiveRequestIds: [],
        reviewedRequestIds: [],
        legacyRequestIds: [],
        errorCode: 'WHATSAPP_SEND_LEDGER_UNAVAILABLE',
      };
    const key = sendLedgerKey(userId, accountId, chatId);
    const raw = window.localStorage.getItem(key);
    let legacyRequestIds: string[] = [];
    if (raw !== null) {
      const parsed = sendLedgerSchema.safeParse(JSON.parse(raw));
      if (!parsed.success || new Set(parsed.data.requestIds).size !== parsed.data.requestIds.length)
        return {
          requestIds: [],
          archiveRequestIds: [],
          reviewedRequestIds: [],
          legacyRequestIds: [],
          errorCode: 'WHATSAPP_SEND_LEDGER_INVALID',
        };
      legacyRequestIds = parsed.data.requestIds;
    }

    const requestIds = new Set(legacyRequestIds);
    const archiveRequestIds: string[] = [];
    const reviewedRequestIds: string[] = [];
    const requestKeyPrefix = `${key}:request:`;
    const reviewedKeyPrefix = `${key}:reviewed:`;
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const storedKey = window.localStorage.key(index);
      if (storedKey?.startsWith(reviewedKeyPrefix)) {
        const requestId = storedKey.slice(reviewedKeyPrefix.length);
        if (
          !z.string().uuid().safeParse(requestId).success ||
          window.localStorage.getItem(storedKey) !== '1'
        )
          return {
            requestIds: [],
            archiveRequestIds: [],
            reviewedRequestIds: [],
            legacyRequestIds,
            errorCode: 'WHATSAPP_SEND_LEDGER_INVALID',
          };
        reviewedRequestIds.push(requestId);
        continue;
      }
      if (!storedKey?.startsWith(requestKeyPrefix)) continue;
      const requestId = storedKey.slice(requestKeyPrefix.length);
      const parsedId = z.string().uuid().safeParse(requestId);
      const parsedStatus = sendLedgerRequestStatusSchema.safeParse(
        window.localStorage.getItem(storedKey),
      );
      if (!parsedId.success || !parsedStatus.success)
        return {
          requestIds: [],
          archiveRequestIds: [],
          reviewedRequestIds: [],
          legacyRequestIds,
          errorCode: 'WHATSAPP_SEND_LEDGER_INVALID',
        };
      if (parsedStatus.data === 'pending') requestIds.add(requestId);
      else if (parsedStatus.data === 'archive_pending') {
        requestIds.add(requestId);
        archiveRequestIds.push(requestId);
      } else {
        requestIds.delete(requestId);
        if (parsedStatus.data === 'reviewed') reviewedRequestIds.push(requestId);
      }
    }
    return {
      requestIds: [...requestIds],
      archiveRequestIds,
      reviewedRequestIds,
      legacyRequestIds,
    };
  } catch {
    return {
      requestIds: [],
      archiveRequestIds: [],
      reviewedRequestIds: [],
      legacyRequestIds: [],
      errorCode: 'WHATSAPP_SEND_LEDGER_UNAVAILABLE',
    };
  }
}

function writeSendLedgerRequest(
  userId: string,
  accountId: string,
  chatId: string,
  clientRequestId: string,
  status: z.infer<typeof sendLedgerRequestStatusSchema>,
): void {
  if (typeof window === 'undefined') throw new Error('WHATSAPP_SEND_LEDGER_UNAVAILABLE');
  window.localStorage.setItem(
    sendLedgerRequestKey(sendLedgerKey(userId, accountId, chatId), clientRequestId),
    status,
  );
}

function markSendLedgerArchivePending(
  userId: string,
  accountId: string,
  chatId: string,
  clientRequestId: string,
): void {
  writeSendLedgerRequest(userId, accountId, chatId, clientRequestId, 'archive_pending');
}

function addSendLedgerRequest(
  userId: string,
  accountId: string,
  chatId: string,
  clientRequestId: string,
): void {
  const ledger = readSendLedger(userId, accountId, chatId);
  if (ledger.errorCode) throw new Error(ledger.errorCode);
  if (!ledger.requestIds.includes(clientRequestId))
    writeSendLedgerRequest(userId, accountId, chatId, clientRequestId, 'pending');
}

function removeSendLedgerRequest(
  userId: string,
  accountId: string,
  chatId: string,
  clientRequestId: string,
): void {
  const ledger = readSendLedger(userId, accountId, chatId);
  if (ledger.errorCode) throw new Error(ledger.errorCode);
  if (ledger.legacyRequestIds.includes(clientRequestId))
    writeSendLedgerRequest(userId, accountId, chatId, clientRequestId, 'resolved');
  else if (typeof window !== 'undefined')
    window.localStorage.removeItem(
      sendLedgerRequestKey(sendLedgerKey(userId, accountId, chatId), clientRequestId),
    );
  else throw new Error('WHATSAPP_SEND_LEDGER_UNAVAILABLE');
}

function nextSendLedgerRequestId(
  requestIds: string[],
  lastRecoveredId?: string,
): string | undefined {
  if (requestIds.length === 0) return undefined;
  const lastIndex = lastRecoveredId ? requestIds.indexOf(lastRecoveredId) : -1;
  return requestIds[(lastIndex + 1) % requestIds.length];
}

export type WhatsAppSendOptions = Pick<
  WhatsAppSendRequest,
  'replyTo' | 'mentions' | 'attachment' | 'forward' | 'approvedReply' | 'retryOfRequestId'
>;
export type WhatsAppSendDecision =
  | { accepted: true; clientRequestId: string }
  | { accepted: false; reason: 'WHATSAPP_SEND_REFUSED' };
const contentId = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());

const contentSchema = z
  .object({
    text: z.string(),
    retryOfRequestId: z.string().uuid().optional(),
    approvedReply: z
      .object({
        approvalId: z.string().uuid(),
        conversationId: contentId,
        assistantMessageId: contentId,
      })
      .strict()
      .optional(),
    replyTo: z
      .object({
        messageId: contentId,
        senderId: contentId.optional(),
      })
      .strict()
      .optional(),
    mentions: z.array(contentId).optional(),
    attachment: z
      .object({ uploadId: contentId, voice: z.literal(true).optional() })
      .strict()
      .optional(),
    forward: z
      .object({
        chatId: contentId,
        messageId: contentId,
        confirmed: z.literal(true),
        previewFingerprint: previewFingerprintSchema,
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((content) => !!content.text.trim() || !!content.attachment || !!content.forward)
  .refine((content) => !content.attachment || !content.mentions?.length)
  .refine(
    (content) =>
      !content.attachment?.voice ||
      (!content.text.trim() && !content.replyTo && !content.mentions?.length),
  )
  .refine(
    (content) =>
      !content.forward ||
      (!content.text.trim() &&
        !content.attachment &&
        !content.replyTo &&
        !content.mentions?.length),
  )
  .refine((content) => new Set(content.mentions).size === (content.mentions?.length ?? 0));

function contentIdentity(text: string, options: WhatsAppSendOptions = {}, proof?: AttachmentProof) {
  const parsed = contentSchema.safeParse({ text, ...options });
  if (!parsed.success) return undefined;
  const content = parsed.data;
  return JSON.stringify({
    text: content.text.trim(),
    replyTo: content.replyTo,
    mentions: [...(content.mentions ?? [])].sort(),
    attachment: content.attachment
      ? { ...(proof ?? content.attachment), ...(content.attachment.voice ? { voice: true } : {}) }
      : undefined,
    forward: content.forward,
    approvedReply: content.approvedReply,
  });
}

function requestIdentity(input: SendAttempt) {
  return contentIdentity(
    input.text,
    {
      replyTo: input.replyTo,
      mentions: input.mentions,
      attachment: input.attachment,
      forward: input.forward,
      approvedReply: input.approvedReply,
    },
    input.attachmentProof,
  );
}

export function useWhatsAppSend(userId: string, accountId: string, chatId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const archiveScopeKey = JSON.stringify([userId, scope.session.generation, accountId, chatId]);
  const [ledgerWriteFailureState, setLedgerWriteFailureState] = useState<{
    scopeKey: string;
    requestIds: string[];
  }>({ scopeKey: archiveScopeKey, requestIds: [] });
  const ledgerWriteFailures =
    ledgerWriteFailureState.scopeKey === archiveScopeKey ? ledgerWriteFailureState.requestIds : [];
  const recordLedgerWriteFailure = (requestId: string) => {
    setLedgerWriteFailureState((current) => ({
      scopeKey: archiveScopeKey,
      requestIds:
        current.scopeKey === archiveScopeKey
          ? [...new Set([...current.requestIds, requestId])]
          : [requestId],
    }));
  };
  const clearLedgerWriteFailure = (requestId: string) => {
    setLedgerWriteFailureState((current) => ({
      scopeKey: archiveScopeKey,
      requestIds:
        current.scopeKey === archiveScopeKey
          ? current.requestIds.filter((item) => item !== requestId)
          : [],
    }));
  };
  const [archiveFailureState, setArchiveFailureState] = useState<{
    scopeKey: string;
    failures: WhatsAppArchiveFailure[];
  }>({ scopeKey: archiveScopeKey, failures: [] });
  const archiveFailures =
    archiveFailureState.scopeKey === archiveScopeKey ? archiveFailureState.failures : [];
  useEffect(() => {
    setArchiveFailureState({ scopeKey: archiveScopeKey, failures: [] });
    setLedgerWriteFailureState({ scopeKey: archiveScopeKey, requestIds: [] });
  }, [archiveScopeKey]);
  const { queryClient, session } = scope;
  const attemptKey = [...scope.key, 'manual-send', chatId];
  const historyKey = [...attemptKey, 'uncertain-history'];
  const rejectedKey = [...attemptKey, 'rejected-history'];
  const ledger = readSendLedger(userId, accountId, chatId);
  const attempt = useMemo<{
    current?: SendAttempt;
    inFlight?: string;
    lastRecoveredId?: string;
    retired: boolean;
  }>(
    () => ({
      current: queryClient.getQueryData<SendAttempt>([
        'leaf-whatsapp',
        userId,
        session.generation,
        accountId,
        'manual-send',
        chatId,
      ]),
      retired: false,
    }),
    [queryClient, userId, session.generation, accountId, chatId],
  );
  const recoverableRequestIds = ledger.requestIds.filter(
    (requestId) => !ledger.archiveRequestIds.includes(requestId),
  );
  const recoveryRequestId =
    !attempt.lastRecoveredId &&
    attempt.current &&
    recoverableRequestIds.includes(attempt.current.clientRequestId)
      ? attempt.current.clientRequestId
      : nextSendLedgerRequestId(recoverableRequestIds, attempt.lastRecoveredId);
  const uncertainHistory = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
  const rejectedQuery = useQuery<RejectedAttempt[]>(
    rejectedKey,
    () => queryClient.getQueryData<RejectedAttempt[]>(rejectedKey) ?? [],
    { enabled: false },
  );
  const rejectedHistory = rejectedQuery.data ?? [];
  const recordRejected = (input: SendAttempt) => {
    queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
      current.some((attempt) => attempt.input.clientRequestId === input.clientRequestId)
        ? current
        : [...current, { input, rejectedAt: new Date().toISOString() }],
    );
  };
  const dismissRejected = (clientRequestId: string) => {
    queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
      current.filter((attempt) => attempt.input.clientRequestId !== clientRequestId),
    );
  };
  const resolveRejectedRetry = (clientRequestId: string) => {
    queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
      current.filter((attempt) => attempt.retryRequestId !== clientRequestId),
    );
  };
  const releaseRejectedRetry = (clientRequestId: string) => {
    queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
      current.map((entry) =>
        entry.retryRequestId === clientRequestId ? { ...entry, retryRequestId: undefined } : entry,
      ),
    );
  };
  const currentAttempt = useRef(attempt);
  currentAttempt.current = attempt;
  const check = () => {
    scope.check();
    if (attempt.retired || currentAttempt.current !== attempt)
      throw new Error('WHATSAPP_SEND_RETIRED');
  };
  const archiveRetry = useMutation<string, Error, string>(
    async (providerMessageId) => {
      check();
      await refreshWhatsAppArchive(accountId, chatId, providerMessageId, check);
      check();
      await queryClient.invalidateQueries([
        'leaf-whatsapp',
        userId,
        scope.session.generation,
        accountId,
      ]);
      check();
      return providerMessageId;
    },
    {
      retry: false,
      onSuccess: (providerMessageId) => {
        const failure = archiveFailures.find(
          (item) => item.providerMessageId === providerMessageId,
        );
        if (!attempt.retired && isLeafSessionCurrent(scope.session)) {
          if (failure) {
            try {
              removeSendLedgerRequest(userId, accountId, chatId, failure.clientRequestId);
              clearLedgerWriteFailure(failure.clientRequestId);
            } catch {
              recordLedgerWriteFailure(failure.clientRequestId);
            }
          }
          setArchiveFailureState((current) => ({
            scopeKey: archiveScopeKey,
            failures:
              current.scopeKey === archiveScopeKey
                ? current.failures.filter(
                    (failure) => failure.providerMessageId !== providerMessageId,
                  )
                : [],
          }));
        }
      },
    },
  );
  const mutation = useMutation<
    { result: WhatsAppSendStatus; session: LeafSessionLifetime; archiveError?: Error },
    Error,
    | { kind: 'send'; input: SendAttempt }
    | { kind: 'recover'; input: SendAttempt | SendRecoveryInput }
  >(
    async ({ kind, input }) => {
      check();
      if (
        !accountId.trim() ||
        !chatId.trim() ||
        input.chatId !== chatId ||
        !z
          .object({ chatId: contentId, clientRequestId: z.string().uuid() })
          .safeParse({ chatId: input.chatId, clientRequestId: input.clientRequestId }).success ||
        (kind === 'send' && !requestIdentity(input))
      )
        throw new Error('WHATSAPP_SEND_INPUT_INVALID');
      const url = `${whatsappAccountUrl(accountId)}/${kind === 'send' ? 'send' : `sends/${encodeURIComponent(input.clientRequestId)}`}`;
      let response: unknown;
      if (kind === 'send') {
        // Attachment proof and display metadata stay local; only send inputs go over the wire.
        const {
          attachmentProof: _attachmentProof,
          attachmentDisplay: _attachmentDisplay,
          ...wireInput
        } = input;
        response = await request.post(`${url}?sendRecovery=prior-request-id-v1`, wireInput);
      } else response = await request.get(url);
      check();
      const result = sendStatus.parse(response);
      if (
        result.accountId !== accountId ||
        result.chatId !== chatId ||
        result.clientRequestId !== input.clientRequestId ||
        (kind === 'send' && result.status !== 'sent')
      )
        throw new Error('WHATSAPP_SEND_RESPONSE_INVALID');
      if (result.status === 'rejected' && 'text' in input) {
        if (input.retryOfRequestId) releaseRejectedRetry(input.clientRequestId);
        else recordRejected(input);
      } else if (result.status === 'sent') resolveRejectedRetry(result.clientRequestId);
      let archiveError: Error | undefined;
      if (result.status === 'sent') {
        const recoveredInput =
          attempt.current?.clientRequestId === result.clientRequestId
            ? attempt.current
            : uncertainHistory.find(
                ({ input: previous }) => previous.clientRequestId === result.clientRequestId,
              )?.input;
        const sentInput = 'text' in input ? input : recoveredInput;
        const optimistic = acknowledgedMessage(
          sentInput,
          result,
          queryClient,
          userId,
          scope.session.generation,
          accountId,
        );
        if (optimistic) {
          const messageKey = whatsappAcknowledgedMessagesQueryKey(
            userId,
            scope.session.generation,
            accountId,
            chatId,
          );
          queryClient.setQueryData<WhatsAppMessage[]>(messageKey, (current) =>
            addAcknowledgedMessage(current, optimistic),
          );
          check();
        }
        if (
          result.providerHistory === 'stored' &&
          (kind !== 'recover' ||
            !('forward' in input && input.forward) ||
            ('text' in input && !!requestIdentity(input)))
        ) {
          try {
            await refreshWhatsAppArchive(accountId, chatId, result.providerMessageId, check);
          } catch (error) {
            check();
            archiveError = error instanceof Error ? error : new Error('WHATSAPP_CAPTURE_FAILED');
          }
        }
        if (archiveError) {
          const failure: WhatsAppArchiveFailure = {
            clientRequestId: result.clientRequestId,
            providerMessageId: result.providerMessageId,
          };
          setArchiveFailureState((current) => {
            const failures = current.scopeKey === archiveScopeKey ? current.failures : [];
            return {
              scopeKey: archiveScopeKey,
              failures: failures.some(
                (existing) => existing.providerMessageId === failure.providerMessageId,
              )
                ? failures
                : [...failures, failure],
            };
          });
          try {
            markSendLedgerArchivePending(userId, accountId, chatId, result.clientRequestId);
            clearLedgerWriteFailure(result.clientRequestId);
          } catch {
            recordLedgerWriteFailure(result.clientRequestId);
          }
        }
        await scope.queryClient.invalidateQueries([
          'leaf-whatsapp',
          userId,
          scope.session.generation,
          accountId,
        ]);
        check();
      }
      if ((result.status === 'sent' || result.status === 'rejected') && !archiveError) {
        try {
          removeSendLedgerRequest(userId, accountId, chatId, result.clientRequestId);
          clearLedgerWriteFailure(result.clientRequestId);
        } catch {
          if (result.status === 'sent') recordLedgerWriteFailure(result.clientRequestId);
        }
      }
      if (
        (result.status === 'sent' || result.status === 'rejected') &&
        attempt.current?.clientRequestId === result.clientRequestId
      )
        scope.queryClient.removeQueries(attemptKey, { exact: true });
      return { result, session: scope.session, archiveError };
    },
    {
      retry: false,
      onSuccess: (value, variables) => {
        if (variables.kind === 'recover' && isLeafSessionCurrent(value.session))
          attempt.lastRecoveredId = variables.input.clientRequestId;
      },
      onError: (error, variables) => {
        if (
          variables.kind !== 'send' ||
          attempt.retired ||
          !isLeafSessionCurrent(scope.session) ||
          attempt.current?.clientRequestId !== variables.input.clientRequestId
        )
          return;
        if (!isAxiosError(error)) return;
        const response = error.response?.data;
        const duplicate = duplicateProof.safeParse(response);
        const rejected = retryProof.safeParse(response);
        const unavailableRetry =
          !!variables.input.retryOfRequestId && unavailableRetryProof.safeParse(response).success;
        if (!rejected.success && !duplicate.success && !unavailableRetry) return;
        if (unavailableRetry) releaseRejectedRetry(variables.input.clientRequestId);
        if (rejected.success) {
          if (variables.input.retryOfRequestId)
            releaseRejectedRetry(variables.input.clientRequestId);
          else recordRejected(variables.input);
        }
        try {
          if (
            duplicate.success &&
            duplicate.data.client_request_id &&
            duplicate.data.client_request_id !== variables.input.clientRequestId
          )
            addSendLedgerRequest(userId, accountId, chatId, duplicate.data.client_request_id);
          removeSendLedgerRequest(userId, accountId, chatId, variables.input.clientRequestId);
        } catch {
          return;
        }
        scope.queryClient.removeQueries(attemptKey, { exact: true });
        attempt.current = undefined;
      },
      onSettled: (_data, _error, variables) => {
        if (attempt.inFlight === variables.input.clientRequestId) attempt.inFlight = undefined;
        if (!attempt.retired && isLeafSessionCurrent(scope.session))
          void queryClient.invalidateQueries([...scope.key, chatId, QueryKeys.whatsappFailedSends]);
      },
    },
  );
  const { reset } = mutation;
  useEffect(() => {
    attempt.retired = false;
    reset();
    return () => {
      attempt.retired = true;
    };
  }, [reset, attempt]);
  const data =
    mutation.data &&
    isLeafSessionCurrent(mutation.data.session) &&
    mutation.data.session.accountId === userId &&
    mutation.data.result.accountId === accountId &&
    mutation.data.result.chatId === chatId
      ? mutation.data.result
      : undefined;
  const unresolved =
    !!ledger.errorCode ||
    recoverableRequestIds.some(
      (requestId) =>
        !ledgerWriteFailures.includes(requestId) &&
        !(data?.status === 'sent' && data.clientRequestId === requestId),
    ) ||
    (!!attempt.current && data?.status !== 'sent' && data?.status !== 'rejected');
  let acknowledgedInput: SendAttempt | undefined;
  if (data?.status === 'sent') {
    acknowledgedInput =
      attempt.current?.clientRequestId === data.clientRequestId
        ? attempt.current
        : uncertainHistory.find(({ input }) => input.clientRequestId === data.clientRequestId)
            ?.input;
  }
  const available = () => {
    const features = queryClient.getQueryData<{ connections: boolean; manualSend: boolean }>([
      'leaf-whatsapp',
      userId,
      session.generation,
      undefined,
      'features',
    ]);
    const connection = queryClient.getQueryData<{ verifiedConnected: boolean }>(
      whatsappConnectionQueryKey(userId, session.generation, accountId),
    );
    return (
      features?.connections === true &&
      features.manualSend === true &&
      connection?.verifiedConnected === true
    );
  };
  const uploadReceipt = (
    options: WhatsAppSendOptions,
    provided?: WhatsAppUploadResult,
  ): WhatsAppUploadResult | undefined => {
    if (!options.attachment) return;
    const receipt =
      provided ??
      queryClient.getQueryData<WhatsAppUploadResult>(
        whatsappUploadProofKey(scope.key, chatId, options.attachment.uploadId),
      );
    if (receipt?.uploadId !== options.attachment.uploadId || receipt.chatId !== chatId) return;
    return receipt;
  };
  const attachmentProof = (
    options: WhatsAppSendOptions,
    provided?: WhatsAppUploadResult,
  ): AttachmentProof | undefined => {
    const receipt = uploadReceipt(options, provided);
    if (!receipt) return;
    const proof = z
      .object({
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        byteLength: z.number().int().positive().safe(),
      })
      .safeParse({ sha256: receipt.sha256, byteLength: receipt.byteLength });
    return proof.success ? proof.data : undefined;
  };
  const attachmentDisplay = (
    options: WhatsAppSendOptions,
    provided?: WhatsAppUploadResult,
  ): AttachmentDisplay | undefined => {
    const receipt = uploadReceipt(options, provided);
    if (!receipt) return;
    return {
      uploadId: receipt.uploadId,
      chatId: receipt.chatId,
      filename: receipt.filename,
      mimeType: receipt.mimeType,
    };
  };
  const canSendNew = (
    text: string,
    options: WhatsAppSendOptions = {},
    provided?: WhatsAppUploadResult,
  ) => {
    const proof = attachmentProof(options, provided);
    const content = contentIdentity(text, options, proof);
    const currentLedger = readSendLedger(userId, accountId, chatId);
    const history = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
    const cachedAttempt = queryClient.getQueryData<SendAttempt>(attemptKey);
    const unresolvedInputs = [
      ...(attempt.current &&
      !(
        data?.clientRequestId === attempt.current.clientRequestId &&
        (data.status === 'sent' || data.status === 'rejected')
      )
        ? [attempt.current]
        : []),
      ...history
        .filter(({ input }) => currentLedger.requestIds.includes(input.clientRequestId))
        .map(({ input }) => input),
    ];
    return (
      scope.active &&
      isLeafSessionCurrent(session) &&
      !currentLedger.errorCode &&
      !attempt.retired &&
      currentAttempt.current === attempt &&
      (!options.forward || !!options.retryOfRequestId) &&
      !options.approvedReply &&
      !attempt.inFlight &&
      available() &&
      !!content &&
      (!options.attachment || !!proof) &&
      !(
        options.attachment &&
        ((attempt.current?.attachment &&
          cachedAttempt?.clientRequestId === attempt.current.clientRequestId &&
          cachedAttempt.attachment?.uploadId !== attempt.current.attachment.uploadId) ||
          unresolvedInputs.some((input) => input.attachment && !input.attachmentProof))
      ) &&
      !unresolvedInputs.some(
        (input) =>
          requestIdentity(input) === content ||
          (!!input.forward &&
            !!options.forward &&
            input.forward.chatId === options.forward.chatId &&
            input.forward.messageId === options.forward.messageId),
      )
    );
  };
  const { mutate: _mutate, mutateAsync: _mutateAsync, ...state } = mutation;
  const archiveFailure = archiveFailures[0];
  const archiveRequestId = ledger.archiveRequestIds[0];
  const archiveError =
    archiveFailure || archiveRequestId ? new Error('WHATSAPP_CAPTURE_FAILED') : undefined;
  const lastVariables = mutation.variables;
  const confirmedRejectedAttempt =
    lastVariables?.kind === 'send'
      ? rejectedHistory.find(
          ({ input }) => input.clientRequestId === lastVariables.input.clientRequestId,
        )
      : undefined;
  const send = (
    text: string,
    options: WhatsAppSendOptions = {},
    providedUpload?: WhatsAppUploadResult,
  ): WhatsAppSendDecision => {
    check();
    const currentLedger = readSendLedger(userId, accountId, chatId);
    const history = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
    const knownIds = new Set([
      ...(attempt.current ? [attempt.current.clientRequestId] : []),
      ...history.map(({ input }) => input.clientRequestId),
      ...ledgerWriteFailures,
      ...(data?.status === 'sent' ? [data.clientRequestId] : []),
    ]);
    const proof = attachmentProof(options, providedUpload);
    const display = attachmentDisplay(options, providedUpload);
    const content = contentIdentity(text, options, proof);
    if (
      attempt.inFlight ||
      !!currentLedger.errorCode ||
      currentLedger.requestIds.some(
        (requestId) =>
          !currentLedger.archiveRequestIds.includes(requestId) && !knownIds.has(requestId),
      ) ||
      !available() ||
      (attempt.current &&
        (!data ||
          data.clientRequestId !== attempt.current.clientRequestId ||
          !['sent', 'rejected'].includes(data.status))) ||
      !accountId.trim() ||
      !chatId.trim() ||
      !content ||
      (attempt.current?.forward &&
        options.forward &&
        data?.status !== 'rejected' &&
        attempt.current.forward.chatId === options.forward.chatId &&
        attempt.current.forward.messageId === options.forward.messageId) ||
      history.some(
        ({ input }) =>
          !requestIdentity(input) ||
          requestIdentity(input) === content ||
          (input.forward &&
            options.forward &&
            input.forward.chatId === options.forward.chatId &&
            input.forward.messageId === options.forward.messageId),
      ) ||
      (history.length > 0 &&
        !!options.attachment &&
        (!proof || history.some(({ input }) => input.attachment && !input.attachmentProof)))
    )
      return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    attempt.current = {
      ...contentSchema.parse({ text, ...options }),
      chatId,
      clientRequestId: crypto.randomUUID(),
      ...(proof ? { attachmentProof: proof } : {}),
      ...(display ? { attachmentDisplay: display } : {}),
    };
    try {
      addSendLedgerRequest(userId, accountId, chatId, attempt.current.clientRequestId);
    } catch {
      attempt.current = undefined;
      return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    }
    scope.queryClient.setQueryData(attemptKey, attempt.current);
    attempt.inFlight = attempt.current.clientRequestId;
    const input = attempt.current;
    mutation.mutate({ kind: 'send', input });
    return { accepted: true, clientRequestId: input.clientRequestId };
  };
  const sendNew = (
    text: string,
    options: WhatsAppSendOptions = {},
    providedUpload?: WhatsAppUploadResult,
  ): WhatsAppSendDecision => {
    check();
    if (!canSendNew(text, options, providedUpload))
      return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    // The server's content fence also covers prior attempts restored only by request ID.
    const previousAttempt = attempt.current;
    const proof = attachmentProof(options, providedUpload);
    const display = attachmentDisplay(options, providedUpload);
    const next = {
      ...contentSchema.parse({ text, ...options }),
      chatId,
      clientRequestId: crypto.randomUUID(),
      ...(proof ? { attachmentProof: proof } : {}),
      ...(display ? { attachmentDisplay: display } : {}),
    };
    try {
      addSendLedgerRequest(userId, accountId, chatId, next.clientRequestId);
    } catch {
      return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    }
    if (
      previousAttempt &&
      readSendLedger(userId, accountId, chatId).requestIds.includes(previousAttempt.clientRequestId)
    ) {
      queryClient.setQueryData<UncertainAttempt[]>(historyKey, (history = []) => [
        ...history,
        { input: previousAttempt },
      ]);
    }
    attempt.current = next;
    queryClient.setQueryData(attemptKey, next);
    attempt.inFlight = next.clientRequestId;
    mutation.mutate({ kind: 'send', input: next });
    return { accepted: true, clientRequestId: next.clientRequestId };
  };
  const rejectedDraft = (clientRequestId: string) => {
    const rejected = queryClient
      .getQueryData<RejectedAttempt[]>(rejectedKey)
      ?.find((entry) => entry.input.clientRequestId === clientRequestId);
    if (!rejected || rejected.retryRequestId) return;
    const { input } = rejected;
    const options: WhatsAppSendOptions = {
      ...(!input.approvedReply ? { retryOfRequestId: clientRequestId } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(input.mentions ? { mentions: input.mentions } : {}),
      ...(input.attachment ? { attachment: input.attachment } : {}),
      ...(input.forward ? { forward: input.forward } : {}),
      ...(input.approvedReply ? { approvedReply: input.approvedReply } : {}),
    };
    const receipt = input.attachment
      ? queryClient.getQueryData<WhatsAppUploadResult>(
          whatsappUploadProofKey(scope.key, chatId, input.attachment.uploadId),
        )
      : undefined;
    return { text: input.text, options, receipt };
  };
  const canRetryRejected = (clientRequestId: string) => {
    const draft = rejectedDraft(clientRequestId);
    return (
      !!draft &&
      available() &&
      (!unresolved || canSendNew(draft.text, draft.options, draft.receipt))
    );
  };
  const retryRejected = (clientRequestId: string): WhatsAppSendDecision => {
    const draft = rejectedDraft(clientRequestId);
    if (!draft) return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    const dispatch = unresolved ? sendNew : send;
    const decision = dispatch(draft.text, draft.options, draft.receipt);
    if (decision.accepted)
      queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
        current.map((entry) =>
          entry.input.clientRequestId === clientRequestId
            ? { ...entry, retryRequestId: decision.clientRequestId }
            : entry,
        ),
      );
    return decision;
  };
  const retrySaved = (
    failure: WhatsAppFailedSend,
    receipt?: WhatsAppUploadResult,
  ): WhatsAppSendDecision => {
    if (failure.chatId !== chatId || failure.retryPending || (failure.hasAttachment && !receipt))
      return { accepted: false, reason: 'WHATSAPP_SEND_REFUSED' };
    const options: WhatsAppSendOptions = {
      retryOfRequestId: failure.clientRequestId,
      ...(failure.forward ? { forward: failure.forward } : {}),
      ...(failure.replyTo ? { replyTo: failure.replyTo } : {}),
      ...(failure.mentions ? { mentions: failure.mentions } : {}),
      ...(receipt
        ? { attachment: { uploadId: receipt.uploadId, ...(failure.voice ? { voice: true } : {}) } }
        : {}),
    };
    const decision = (unresolved ? sendNew : send)(failure.text, options, receipt);
    if (decision.accepted)
      queryClient.setQueryData<RejectedAttempt[]>(rejectedKey, (current = []) =>
        current.map((entry) =>
          entry.input.clientRequestId === failure.clientRequestId
            ? { ...entry, retryRequestId: decision.clientRequestId }
            : entry,
        ),
      );
    return decision;
  };
  return {
    ...state,
    data,
    active: scope.active,
    retire: () => {
      attempt.retired = true;
    },
    unresolved,
    unresolvedRequestId: unresolved
      ? (recoveryRequestId ?? attempt.current?.clientRequestId)
      : undefined,
    uncertainHistory: scope.active ? uncertainHistory : [],
    reviewedRequestIds: scope.active ? ledger.reviewedRequestIds : [],
    canSendNew,
    archiveError,
    ledgerPersistenceError: ledgerWriteFailures.length > 0,
    archiveRetrying:
      archiveRetry.isLoading ||
      (!!mutation.isLoading &&
        mutation.variables?.kind === 'recover' &&
        ledger.archiveRequestIds.includes(mutation.variables.input.clientRequestId)),
    acknowledgedText: acknowledgedInput?.text,
    acknowledgedInput,
    errorCode:
      ledger.errorCode ??
      (isAxiosError<{ error_code?: string }>(mutation.error)
        ? mutation.error.response?.data?.error_code
        : mutation.error?.message),
    send,
    canRetryRejected,
    retryRejected,
    retrySaved,
    dismissRejected,
    rejectedHistory: scope.active ? rejectedHistory : [],
    confirmedRejectedAttempt: scope.active ? confirmedRejectedAttempt : undefined,
    sendNew,
    recover: () => {
      check();
      if (attempt.inFlight || archiveRetry.isLoading) return;
      const currentLedger = readSendLedger(userId, accountId, chatId);
      if (currentLedger.errorCode && !attempt.current) return;
      const recoverableRequestIds = currentLedger.requestIds.filter(
        (requestId) => !currentLedger.archiveRequestIds.includes(requestId),
      );
      const ledgerRequestId =
        !attempt.lastRecoveredId &&
        attempt.current &&
        recoverableRequestIds.includes(attempt.current.clientRequestId)
          ? attempt.current.clientRequestId
          : nextSendLedgerRequestId(recoverableRequestIds, attempt.lastRecoveredId);
      let input: SendAttempt | SendRecoveryInput | undefined;
      if (attempt.current && attempt.current.clientRequestId === ledgerRequestId)
        input = attempt.current;
      else if (ledgerRequestId) input = { chatId, clientRequestId: ledgerRequestId };
      else input = attempt.current;
      if (!input) return;
      attempt.inFlight = input.clientRequestId;
      mutation.mutate({ kind: 'recover', input });
    },
    retryArchive: () => {
      check();
      if (archiveRetry.isLoading || mutation.isLoading) return;
      if (archiveFailure) {
        archiveRetry.mutate(archiveFailure.providerMessageId);
        return;
      }
      if (!archiveRequestId) return;
      const input: SendAttempt | SendRecoveryInput =
        attempt.current?.clientRequestId === archiveRequestId
          ? attempt.current
          : { chatId, clientRequestId: archiveRequestId };
      attempt.inFlight = archiveRequestId;
      mutation.mutate({ kind: 'recover', input });
    },
  };
}
