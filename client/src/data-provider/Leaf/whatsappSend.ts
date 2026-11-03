import { useCallback, useEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { request } from 'librechat-data-provider';
import { useMutation } from '@tanstack/react-query';
import type {
  WhatsAppSendRequest,
  WhatsAppSendStatus,
  WhatsAppUploadResult,
  WhatsAppForwardPreview,
  WhatsAppForwardSource,
} from '../../../../packages/data-provider/src/whatsappSend';
import type { LeafSessionLifetime } from './session';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';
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

async function refreshWhatsAppArchive(accountId: string, check: () => void): Promise<void> {
  let failureCount = 0;
  for (;;) {
    try {
      const result = await request.post(`${whatsappAccountUrl(accountId)}/sync`, {});
      check();
      archiveSyncResult.parse(result);
      return;
    } catch (error) {
      check();
      if (!shouldRetryArchiveSync(error, failureCount)) throw error;
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, Math.min(500 * 2 ** failureCount, 4000));
      });
      check();
      failureCount += 1;
    }
  }
}

type AttachmentProof = Pick<WhatsAppUploadResult, 'sha256' | 'byteLength'>;
type SendAttempt = WhatsAppSendRequest & { attachmentProof?: AttachmentProof };
type UncertainAttempt = {
  input: SendAttempt;
  result: WhatsAppSendStatus & { status: 'uncertain' };
};
type SendLedger = {
  requestIds: string[];
  reviewedRequestIds: string[];
  legacyRequestIds: string[];
  errorCode?: string;
};
type SendRecoveryInput = Pick<WhatsAppSendRequest, 'chatId' | 'clientRequestId'>;

const sendLedgerSchema = z
  .object({ version: z.literal(1), requestIds: z.array(z.string().uuid()) })
  .strict();
const sendLedgerRequestStatusSchema = z.enum(['pending', 'resolved', 'reviewed']);

function sendLedgerKey(userId: string, accountId: string, chatId: string): string {
  return `leaf:whatsapp:send-ledger:v1:${[userId, accountId, chatId]
    .map(encodeURIComponent)
    .join(':')}`;
}

function sendLedgerRequestKey(ledgerKey: string, clientRequestId: string): string {
  return `${ledgerKey}:request:${clientRequestId}`;
}

function sendLedgerReviewedKey(ledgerKey: string, clientRequestId: string): string {
  return `${ledgerKey}:reviewed:${clientRequestId}`;
}

function readSendLedger(userId: string, accountId: string, chatId: string): SendLedger {
  try {
    if (typeof window === 'undefined')
      return {
        requestIds: [],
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
          reviewedRequestIds: [],
          legacyRequestIds: [],
          errorCode: 'WHATSAPP_SEND_LEDGER_INVALID',
        };
      legacyRequestIds = parsed.data.requestIds;
    }

    const requestIds = new Set(legacyRequestIds);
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
          reviewedRequestIds: [],
          legacyRequestIds,
          errorCode: 'WHATSAPP_SEND_LEDGER_INVALID',
        };
      if (parsedStatus.data === 'pending') requestIds.add(requestId);
      else {
        requestIds.delete(requestId);
        if (parsedStatus.data === 'reviewed') reviewedRequestIds.push(requestId);
      }
    }
    return { requestIds: [...requestIds], reviewedRequestIds, legacyRequestIds };
  } catch {
    return {
      requestIds: [],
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

function markSendLedgerReviewed(
  userId: string,
  accountId: string,
  chatId: string,
  clientRequestId: string,
): void {
  if (typeof window === 'undefined') throw new Error('WHATSAPP_SEND_LEDGER_UNAVAILABLE');
  const key = sendLedgerKey(userId, accountId, chatId);
  window.localStorage.setItem(sendLedgerRequestKey(key, clientRequestId), 'resolved');
  window.localStorage.setItem(sendLedgerReviewedKey(key, clientRequestId), '1');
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
  'replyTo' | 'mentions' | 'attachment' | 'forward' | 'approvedReply'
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

function requestIdentity(input: SendAttempt, withProof = true) {
  return contentIdentity(
    input.text,
    {
      replyTo: input.replyTo,
      mentions: input.mentions,
      attachment: input.attachment,
      forward: input.forward,
      approvedReply: input.approvedReply,
    },
    withProof ? input.attachmentProof : undefined,
  );
}

export function useWhatsAppSend(userId: string, accountId: string, chatId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const { queryClient, session } = scope;
  const attemptKey = [...scope.key, 'manual-send', chatId];
  const historyKey = [...attemptKey, 'uncertain-history'];
  const ledger = readSendLedger(userId, accountId, chatId);
  const attempt = useMemo<{
    current?: SendAttempt;
    inFlight?: string;
    lastRecoveredId?: string;
    legacyPriorId?: string;
    retired: boolean;
    proof?: WhatsAppSendStatus;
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
  const recoveryRequestId =
    !attempt.lastRecoveredId &&
    attempt.current &&
    ledger.requestIds.includes(attempt.current.clientRequestId)
      ? attempt.current.clientRequestId
      : nextSendLedgerRequestId(ledger.requestIds, attempt.lastRecoveredId);
  const uncertainHistory = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
  const knownRequestIds = new Set([
    ...(attempt.current ? [attempt.current.clientRequestId] : []),
    ...uncertainHistory.map(({ input }) => input.clientRequestId),
  ]);
  const hasUnrestoredLedgerEntry = ledger.requestIds.some(
    (requestId) => !knownRequestIds.has(requestId),
  );
  const currentAttempt = useRef(attempt);
  currentAttempt.current = attempt;
  const check = () => {
    scope.check();
    if (attempt.retired || currentAttempt.current !== attempt)
      throw new Error('WHATSAPP_SEND_RETIRED');
  };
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
        // Attachment proof stays in the local attempt ledger, never the send API body.
        const { attachmentProof: _attachmentProof, ...wireInput } = input;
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
      let archiveError: Error | undefined;
      if (result.status === 'sent') {
        if (
          result.providerHistory === 'stored' &&
          (kind !== 'recover' ||
            !('forward' in input && input.forward) ||
            ('text' in input && !!requestIdentity(input)))
        ) {
          try {
            await refreshWhatsAppArchive(accountId, check);
          } catch (error) {
            check();
            archiveError = error instanceof Error ? error : new Error('WHATSAPP_CAPTURE_FAILED');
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
      if (
        result.status === 'sent' &&
        attempt.legacyPriorId &&
        attempt.current?.clientRequestId === result.clientRequestId
      ) {
        markSendLedgerReviewed(userId, accountId, chatId, attempt.legacyPriorId);
        attempt.legacyPriorId = undefined;
      }
      if (result.status === 'sent' || result.status === 'rejected')
        removeSendLedgerRequest(userId, accountId, chatId, result.clientRequestId);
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
        if (
          variables.kind === 'recover' &&
          value.result.status === 'uncertain' &&
          !attempt.retired &&
          isLeafSessionCurrent(value.session) &&
          attempt.inFlight === variables.input.clientRequestId &&
          (attempt.current?.clientRequestId === value.result.clientRequestId ||
            (!attempt.current &&
              readSendLedger(userId, accountId, chatId).requestIds.includes(
                value.result.clientRequestId,
              )))
        )
          attempt.proof = value.result;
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
        if (!retryProof.safeParse(response).success && !duplicate.success) return;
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
      },
    },
  );
  const { reset } = mutation;
  useEffect(() => {
    attempt.retired = false;
    reset();
    return () => {
      attempt.retired = true;
      attempt.proof = undefined;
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
    ledger.requestIds.length > 0 ||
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
    const connection = queryClient.getQueryData<{ verifiedConnected: boolean }>([
      ...scope.key,
      'connection',
    ]);
    return (
      features?.connections === true &&
      features.manualSend === true &&
      connection?.verifiedConnected === true
    );
  };
  const attachmentProof = (options: WhatsAppSendOptions): AttachmentProof | undefined => {
    if (!options.attachment) return;
    const receipt = queryClient.getQueryData<WhatsAppUploadResult>(
      whatsappUploadProofKey(scope.key, chatId, options.attachment.uploadId),
    );
    if (receipt?.uploadId !== options.attachment.uploadId || receipt.chatId !== chatId) return;
    const proof = z
      .object({
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        byteLength: z.number().int().positive().safe(),
      })
      .safeParse({ sha256: receipt.sha256, byteLength: receipt.byteLength });
    return proof.success ? proof.data : undefined;
  };
  const canSendNew = (text: string, options: WhatsAppSendOptions = {}) => {
    const proof = attachmentProof(options);
    const content = contentIdentity(text, options, proof);
    const cached = queryClient.getQueryData<SendAttempt>(attemptKey);
    const history = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
    const currentIdentity = attempt.current && requestIdentity(attempt.current);
    const cachedIdentity = cached && requestIdentity(cached);
    const recoveredLegacy =
      !attempt.current &&
      !cached &&
      ledger.requestIds.length === 1 &&
      ledger.requestIds[0] === data?.clientRequestId;
    return (
      scope.active &&
      isLeafSessionCurrent(session) &&
      !ledger.errorCode &&
      (!hasUnrestoredLedgerEntry || recoveredLegacy) &&
      !attempt.retired &&
      currentAttempt.current === attempt &&
      !options.forward &&
      !attempt.current?.forward &&
      !attempt.inFlight &&
      mutation.isSuccess &&
      mutation.variables?.kind === 'recover' &&
      data?.status === 'uncertain' &&
      attempt.proof === data &&
      (recoveredLegacy ||
        (data.clientRequestId === attempt.current?.clientRequestId &&
          data.clientRequestId === cached?.clientRequestId &&
          !!cached &&
          !!currentIdentity &&
          !!cachedIdentity &&
          cachedIdentity === currentIdentity &&
          requestIdentity(cached, false) === requestIdentity(attempt.current, false))) &&
      history.every(({ input }) => !!requestIdentity(input)) &&
      available() &&
      (!options.attachment ||
        (!!proof &&
          (!attempt.current?.attachment || !!attempt.current.attachmentProof) &&
          !history.some(({ input }) => input.attachment && !input.attachmentProof))) &&
      !!content &&
      (!attempt.current || content !== requestIdentity(attempt.current)) &&
      !history.some(({ input }) => requestIdentity(input) === content)
    );
  };
  const { mutate: _mutate, mutateAsync: _mutateAsync, ...state } = mutation;
  return {
    ...state,
    data,
    active: scope.active,
    retire: () => {
      attempt.retired = true;
      attempt.proof = undefined;
    },
    unresolved,
    unresolvedRequestId: unresolved
      ? (recoveryRequestId ?? attempt.current?.clientRequestId)
      : undefined,
    uncertainHistory: scope.active ? uncertainHistory : [],
    reviewedRequestIds: scope.active ? ledger.reviewedRequestIds : [],
    canSendNew,
    archiveError: data?.status === 'sent' ? mutation.data?.archiveError : undefined,
    acknowledgedText: acknowledgedInput?.text,
    acknowledgedInput,
    errorCode:
      ledger.errorCode ??
      (isAxiosError<{ error_code?: string }>(mutation.error)
        ? mutation.error.response?.data?.error_code
        : mutation.error?.message),
    send: (text: string, options: WhatsAppSendOptions = {}): WhatsAppSendDecision => {
      check();
      const currentLedger = readSendLedger(userId, accountId, chatId);
      const history = queryClient.getQueryData<UncertainAttempt[]>(historyKey) ?? [];
      const knownIds = new Set([
        ...(attempt.current ? [attempt.current.clientRequestId] : []),
        ...history.map(({ input }) => input.clientRequestId),
      ]);
      const proof = attachmentProof(options);
      const content = contentIdentity(text, options, proof);
      if (
        attempt.inFlight ||
        !!currentLedger.errorCode ||
        currentLedger.requestIds.some((requestId) => !knownIds.has(requestId)) ||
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
      };
      attempt.proof = undefined;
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
    },
    sendNew: (text: string, options: WhatsAppSendOptions = {}) => {
      check();
      if (!canSendNew(text, options) || data?.status !== 'uncertain') return;
      const previousAttempt = attempt.current;
      const legacyRequestId = previousAttempt ? undefined : data.clientRequestId;
      const proof = attachmentProof(options);
      const next = {
        ...contentSchema.parse({ text, ...options }),
        chatId,
        clientRequestId: crypto.randomUUID(),
        ...(proof ? { attachmentProof: proof } : {}),
      };
      try {
        addSendLedgerRequest(userId, accountId, chatId, next.clientRequestId);
      } catch {
        return;
      }
      attempt.proof = undefined;
      attempt.legacyPriorId = legacyRequestId;
      if (previousAttempt) {
        const previous: UncertainAttempt = {
          input: previousAttempt,
          result: { ...data, status: 'uncertain' },
        };
        queryClient.setQueryData<UncertainAttempt[]>(historyKey, (history = []) => [
          ...history,
          previous,
        ]);
      }
      attempt.current = next;
      queryClient.setQueryData(attemptKey, next);
      attempt.inFlight = next.clientRequestId;
      mutation.mutate({ kind: 'send', input: next });
    },
    recover: () => {
      check();
      if (attempt.inFlight) return;
      const currentLedger = readSendLedger(userId, accountId, chatId);
      if (currentLedger.errorCode && !attempt.current) return;
      const ledgerRequestId =
        !attempt.lastRecoveredId &&
        attempt.current &&
        currentLedger.requestIds.includes(attempt.current.clientRequestId)
          ? attempt.current.clientRequestId
          : nextSendLedgerRequestId(currentLedger.requestIds, attempt.lastRecoveredId);
      let input: SendAttempt | SendRecoveryInput | undefined;
      if (attempt.current && attempt.current.clientRequestId === ledgerRequestId)
        input = attempt.current;
      else if (ledgerRequestId) input = { chatId, clientRequestId: ledgerRequestId };
      else input = attempt.current;
      if (!input) return;
      attempt.proof = undefined;
      attempt.inFlight = input.clientRequestId;
      mutation.mutate({ kind: 'recover', input });
    },
  };
}
