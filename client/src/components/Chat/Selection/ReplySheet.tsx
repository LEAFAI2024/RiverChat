import { useCallback, useRef, useState, useEffect } from 'react';
import { z } from 'zod';
import { request } from 'librechat-data-provider';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Textarea,
} from '@librechat/client';
import type { WhatsAppChatReference, WorkReference } from './work';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { MAX_WHATSAPP_REPLY_RECIPIENTS, referenceKey, workTypeLabel } from './work';
import { whatsappAccountUrl } from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import useLocalize from '~/hooks/useLocalize';

export type ReplySheetProps = {
  userId: string;
  conversationId: string;
  messageId: string;
  draft: string;
  recoveredFromStorage?: boolean;
  chats: WhatsAppChatReference[];
  references: WorkReference[];
  onDismiss: () => void;
};

const recipientSchema = z
  .object({
    kind: z.literal('whatsapp_chat'),
    accountId: z.string().uuid(),
    chatId: z.string().trim().min(1).max(512),
    label: z.string().trim().min(1),
  })
  .strict();
const referenceSchema = z
  .object({
    kind: z.enum(['task', 'subtask', 'work_order', 'unit', 'resident', 'group_user']),
    groupId: z.string().trim().min(1),
    id: z.number().int().positive().safe(),
    sourceId: z.string().trim().min(1),
    label: z.string().trim().min(1),
    taskId: z.number().int().positive().safe().optional(),
    houseId: z.number().int().positive().safe().optional(),
  })
  .strict();
const outcomeSchema = z
  .object({
    chatKey: z.string().min(1),
    status: z.enum(['reserved', 'accepted', 'acknowledged', 'rejected', 'uncertain', 'blocked']),
    requestId: z.string().min(1).optional(),
  })
  .strict();
const sendStatusSchema = z.discriminatedUnion('status', [
  z.object({
    accountId: z.string().uuid(),
    chatId: z.string(),
    clientRequestId: z.string().uuid(),
    status: z.literal('sent'),
    providerMessageId: z.string().min(1),
    acknowledgedAt: z.string(),
    providerHistory: z.enum(['stored', 'failed']),
  }),
  z.object({
    accountId: z.string().uuid(),
    chatId: z.string(),
    clientRequestId: z.string().uuid(),
    status: z.enum(['dispatching', 'uncertain', 'rejected']),
    errorCode: z.string().optional(),
  }),
]);
const approvalSchema = z
  .object({
    version: z.literal(1),
    approvalId: z.string().uuid(),
    userId: z.string().trim().min(1),
    conversationId: z.string().trim().min(1),
    messageId: z.string().trim().min(1),
    text: z.string().min(1).max(10000),
    recipients: z.array(recipientSchema).min(1).max(MAX_WHATSAPP_REPLY_RECIPIENTS),
    references: z
      .array(referenceSchema)
      .refine((references) =>
        references.every((reference) => reference.groupId === references[0]?.groupId),
      ),
    outcomes: z.array(outcomeSchema).min(1).max(MAX_WHATSAPP_REPLY_RECIPIENTS),
  })
  .strict();
const serverApprovalSchema = z
  .object({
    approvalId: z.string().uuid(),
    conversationId: z.string().min(1),
    assistantMessageId: z.string().min(1),
    text: z.string().min(1).max(10000),
    recipients: z.array(z.string().min(1)).min(1).max(MAX_WHATSAPP_REPLY_RECIPIENTS),
    references: z
      .array(referenceSchema)
      .max(100)
      .refine((references) =>
        references.every((reference) => reference.groupId === references[0]?.groupId),
      ),
    sends: z.array(
      z.object({
        chatId: z.string().min(1),
        clientRequestId: z.string().uuid(),
        status: z.enum(['dispatching', 'uncertain', 'rejected', 'sent']),
        errorCode: z.string().optional(),
      }),
    ),
  })
  .strict();

type ServerApproval = z.infer<typeof serverApprovalSchema>;

function outcomeForServerSend(
  status: ServerApproval['sends'][number]['status'] | undefined,
): RecipientOutcome['status'] {
  if (status === 'sent') return 'acknowledged';
  if (status === 'rejected') return 'rejected';
  if (status === undefined) return 'blocked';
  return 'uncertain';
}

function sameReferences(left: readonly WorkReference[], right: readonly WorkReference[]): boolean {
  return (
    left.length === right.length &&
    left.every((reference, index) => {
      const other = right[index];
      return (
        reference.kind === other.kind &&
        reference.groupId === other.groupId &&
        reference.id === other.id &&
        reference.sourceId === other.sourceId &&
        reference.label === other.label &&
        reference.taskId === other.taskId &&
        reference.houseId === other.houseId
      );
    })
  );
}

type RecipientOutcome = z.infer<typeof outcomeSchema>;
type Approval = Readonly<{
  version: 1;
  approvalId: string;
  userId: string;
  conversationId: string;
  messageId: string;
  text: string;
  recipients: readonly Readonly<WhatsAppChatReference>[];
  references: readonly Readonly<WorkReference>[];
  outcomes: readonly Readonly<RecipientOutcome>[];
}>;

export function parseStoredApproval(value: unknown): z.infer<typeof approvalSchema> | undefined {
  const parsed = approvalSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function restoredApproval(
  server: ServerApproval,
  userId: string,
  accountId: string,
  chats: WhatsAppChatReference[],
  local?: Approval,
): Approval {
  if (new Set(server.recipients).size !== server.recipients.length)
    throw new Error('WHATSAPP_APPROVAL_RESPONSE_INVALID');
  const sends = new Map(server.sends.map((send) => [send.chatId, send]));
  if (
    sends.size !== server.sends.length ||
    server.sends.some((send) => !server.recipients.includes(send.chatId))
  )
    throw new Error('WHATSAPP_APPROVAL_RESPONSE_INVALID');
  const recipients = server.recipients.map((chatId) => {
    const known = chats.find((chat) => chat.chatId === chatId && chat.accountId === accountId);
    return known ?? { kind: 'whatsapp_chat' as const, accountId, chatId, label: chatId };
  });
  const localMatches =
    local?.approvalId === server.approvalId &&
    local.text === server.text &&
    local.recipients.length === recipients.length &&
    local.recipients.every(
      (chat, index) => chat.chatId === recipients[index].chatId && chat.accountId === accountId,
    );
  return {
    version: 1,
    approvalId: server.approvalId,
    userId,
    conversationId: server.conversationId,
    messageId: server.assistantMessageId,
    text: server.text,
    recipients: localMatches ? local.recipients : recipients,
    references: server.references,
    outcomes: recipients.map((chat) => {
      const send = sends.get(chat.chatId);
      return {
        chatKey: referenceKey(chat),
        status: outcomeForServerSend(send?.status),
        ...(send ? { requestId: send.clientRequestId } : {}),
      };
    }),
  };
}

type StoredApproval = { record?: Approval; blocked: boolean };

function storageKey(userId: string, conversationId: string, messageId: string) {
  return `leaf-whatsapp-reply-v1:${JSON.stringify([userId, conversationId, messageId])}`;
}

function readApproval(userId: string, conversationId: string, messageId: string): StoredApproval {
  if (!userId.trim() || !conversationId.trim() || !messageId.trim() || conversationId === 'new')
    return { blocked: true };
  try {
    const raw = window.sessionStorage.getItem(storageKey(userId, conversationId, messageId));
    if (raw === null) return { blocked: false };
    if (raw.length > 200000) return { blocked: true };
    const record = parseStoredApproval(JSON.parse(raw));
    if (!record) return { blocked: true };
    if (
      record.userId !== userId ||
      record.conversationId !== conversationId ||
      record.messageId !== messageId ||
      !validSources({ userId, chats: record.recipients, references: record.references }) ||
      record.outcomes.length !== record.recipients.length ||
      record.outcomes.some(
        (outcome, index) =>
          outcome.chatKey !== referenceKey(record.recipients[index]) ||
          (['accepted', 'acknowledged', 'rejected'].includes(outcome.status) && !outcome.requestId),
      )
    )
      return { blocked: true };
    return { record, blocked: false };
  } catch {
    return { blocked: true };
  }
}

function writeApproval(record: Approval): boolean {
  try {
    window.sessionStorage.setItem(
      storageKey(record.userId, record.conversationId, record.messageId),
      JSON.stringify(record),
    );
    return true;
  } catch {
    return false;
  }
}

function historicalStatusKey(status: RecipientOutcome['status']) {
  if (status === 'acknowledged') return 'com_ui_whatsapp_send_ack';
  if (status === 'rejected') return 'com_ui_whatsapp_send_rejected';
  if (status === 'blocked') return 'com_ui_whatsapp_send_unavailable';
  return 'com_ui_whatsapp_send_uncertain';
}

function isApprovalNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  const response = error.response;
  if (typeof response !== 'object' || response === null) return false;
  if (!('status' in response) || response.status !== 404 || !('data' in response)) return false;
  const data = response.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    'error_code' in data &&
    data.error_code === 'WHATSAPP_APPROVAL_NOT_FOUND'
  );
}

function validChat(chat: WhatsAppChatReference): boolean {
  return (
    chat.kind === 'whatsapp_chat' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(chat.accountId) &&
    !!chat.chatId.trim() &&
    chat.chatId.length <= 512 &&
    !!chat.label.trim()
  );
}

function validSources(source: Pick<ReplySheetProps, 'userId' | 'chats' | 'references'>) {
  const accountId = source.chats[0]?.accountId;
  const keys = new Set(source.chats.map(referenceKey));
  return (
    !!source.userId.trim() &&
    source.chats.length > 0 &&
    source.chats.length <= MAX_WHATSAPP_REPLY_RECIPIENTS &&
    keys.size === source.chats.length &&
    source.chats.every((chat) => validChat(chat) && chat.accountId === accountId) &&
    new Set(source.references.map((reference) => reference.groupId.trim())).size <= 1 &&
    source.references.every(
      (reference) =>
        !!reference.sourceId.trim() &&
        !!reference.label.trim() &&
        !!reference.groupId.trim() &&
        Number.isSafeInteger(reference.id) &&
        reference.id > 0,
    )
  );
}

function RecipientPreflight({
  userId,
  chat,
  onEligibility,
}: {
  userId: string;
  chat: WhatsAppChatReference;
  onEligibility: (key: string, eligible: boolean) => void;
}) {
  const localize = useLocalize();
  const send = useWhatsAppSend(userId, chat.accountId, chat.chatId);
  const key = referenceKey(chat);
  const eligible = send.active && !send.unresolved && !send.isLoading;
  useEffect(() => onEligibility(key, eligible), [key, eligible, onEligibility]);

  if (!send.unresolved) return null;
  return (
    <div role="status" className="text-text-secondary space-y-1 text-xs">
      <p>{localize('com_ui_leaf_reply_prior_send_pending', { name: chat.label })}</p>
      {send.unresolvedRequestId && <code className="break-all">{send.unresolvedRequestId}</code>}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={send.isLoading}
        onClick={send.recover}
      >
        {localize('com_ui_whatsapp_send_check')}
      </Button>
    </div>
  );
}

function RecipientStatus({
  approval,
  chat,
  enabled,
  claimed,
  onOutcome,
}: {
  approval: Approval;
  chat: Readonly<WhatsAppChatReference>;
  enabled: boolean;
  claimed: Set<string>;
  onOutcome: (key: string, outcome: RecipientOutcome) => void;
}) {
  const localize = useLocalize();
  const send = useWhatsAppSend(approval.userId, chat.accountId, chat.chatId);
  const [blocked, setBlocked] = useState(false);
  const [requestId, setRequestId] = useState<string>();
  const key = referenceKey(chat);

  useEffect(() => {
    if (claimed.has(key)) return;
    claimed.add(key);
    if (
      !enabled ||
      !send.active ||
      send.unresolved ||
      send.data?.status === 'uncertain' ||
      send.isLoading
    ) {
      setBlocked(true);
      onOutcome(key, {
        chatKey: key,
        status: send.unresolved ? 'uncertain' : 'blocked',
        ...(send.unresolvedRequestId ? { requestId: send.unresolvedRequestId } : {}),
      });
      return;
    }
    try {
      const decision = send.send(approval.text, {
        approvedReply: {
          approvalId: approval.approvalId,
          conversationId: approval.conversationId,
          assistantMessageId: approval.messageId,
        },
      });
      if (decision.accepted) {
        onOutcome(key, { chatKey: key, status: 'accepted', requestId: decision.clientRequestId });
        setRequestId(decision.clientRequestId);
      } else {
        setBlocked(true);
        onOutcome(key, { chatKey: key, status: 'blocked' });
      }
    } catch {
      setBlocked(true);
      onOutcome(key, { chatKey: key, status: 'blocked' });
    }
  }, [approval, claimed, enabled, key, onOutcome, send]);

  const acknowledged =
    !!requestId &&
    !send.isLoading &&
    send.data?.status === 'sent' &&
    send.acknowledgedText === approval.text &&
    send.acknowledgedInput?.chatId === chat.chatId &&
    send.acknowledgedInput.clientRequestId === requestId &&
    send.acknowledgedInput.clientRequestId === send.data.clientRequestId &&
    !!send.data.providerMessageId;
  const rejected =
    !!requestId &&
    !send.isLoading &&
    send.data?.status === 'rejected' &&
    send.data.clientRequestId === requestId;
  const settledForRequest =
    !!requestId &&
    !send.isLoading &&
    send.variables?.kind === 'send' &&
    send.variables.input.clientRequestId === requestId &&
    (send.isSuccess || send.isError);
  const uncertain =
    (!requestId && send.unresolved) ||
    (!!requestId &&
      !send.isLoading &&
      ((settledForRequest && !acknowledged && !rejected) ||
        (send.data?.clientRequestId === requestId && send.data.status === 'uncertain')));

  useEffect(() => {
    if (acknowledged) onOutcome(key, { chatKey: key, status: 'acknowledged', requestId });
    else if (rejected) onOutcome(key, { chatKey: key, status: 'rejected', requestId });
    else if (uncertain && requestId)
      onOutcome(key, { chatKey: key, status: 'uncertain', requestId });
  }, [acknowledged, rejected, uncertain, requestId, key, onOutcome]);

  let status = localize('com_ui_whatsapp_send_pending');
  if (acknowledged) status = localize('com_ui_whatsapp_send_ack');
  else if (rejected) status = localize('com_ui_whatsapp_send_rejected');
  else if (uncertain)
    status = localize(
      requestId ? 'com_ui_whatsapp_send_uncertain_compact' : 'com_ui_whatsapp_send_uncertain',
    );
  else if (blocked || !send.active) status = localize('com_ui_whatsapp_send_unavailable');

  return (
    <li className="border-border-light space-y-1 border-t pt-2 text-sm">
      <p className="text-text-primary break-words">{chat.label}</p>
      <p className="text-text-secondary text-xs break-all">
        {localize('com_ui_leaf_whatsapp_account', { id: chat.accountId })} ·{' '}
        {localize('com_ui_leaf_whatsapp_chat', { id: chat.chatId })}
      </p>
      <p role={blocked || uncertain || rejected ? 'alert' : 'status'}>{status}</p>
      {(requestId || send.unresolvedRequestId) && (
        <code className="text-text-secondary text-xs break-all">
          {requestId || send.unresolvedRequestId}
        </code>
      )}
      {send.unresolved && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={send.isLoading}
          onClick={send.recover}
        >
          {localize('com_ui_whatsapp_send_check')}
        </Button>
      )}
      {send.errorCode && (
        <p role="alert" className="text-xs">
          {localize('com_ui_whatsapp_error')}
        </p>
      )}
    </li>
  );
}

/** Mount a new sheet for a new assistant draft; the source props are captured on first render. */
export default function ReplySheet(props: ReplySheetProps) {
  const localize = useLocalize();
  const [source] = useState(() => ({
    userId: props.userId,
    draft: props.draft,
    chats: props.chats.map((chat) => ({ ...chat })),
    references: props.references.map((reference) => ({ ...reference })),
  }));
  const valid = validSources(source);
  const accountId = valid ? source.chats[0].accountId : '';
  const access = useFeatureAccess(PermissionTypes.LEAF_WHATSAPP, true);
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_WHATSAPP,
    permission: Permissions.CREATE,
  });
  const features = useWhatsAppFeatures(source.userId);
  const nativeReply = features.data?.aiReplyMode === 'native';
  const connection = useWhatsAppConnection(
    source.userId,
    accountId,
    !nativeReply && valid && features.data?.connections === true,
  );
  const [draft, setDraft] = useState(source.draft);
  const [selected, setSelected] = useState(() => new Set(source.chats.map(referenceKey)));
  const [eligibleRecipients, setEligibleRecipients] = useState<Record<string, boolean>>({});
  const onEligibility = useCallback((key: string, eligible: boolean) => {
    setEligibleRecipients((current) =>
      current[key] === eligible ? current : { ...current, [key]: eligible },
    );
  }, []);
  const [initialRecord] = useState(() =>
    readApproval(source.userId, props.conversationId, props.messageId),
  );
  const [approval, setApproval] = useState<Approval | undefined>();
  const [historical, setHistorical] = useState(false);
  const [approvalChecked, setApprovalChecked] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [statusCheckFailed, setStatusCheckFailed] = useState(false);
  const [statusCheckError, setStatusCheckError] = useState<string | null>(null);
  const statusController = useRef<AbortController | null>(null);
  useEffect(() => () => statusController.current?.abort(), []);
  const approvalStarted = useRef(false);
  const claimed = useRef(new Set<string>()).current;
  const ready =
    !nativeReply &&
    valid &&
    access &&
    canCreate &&
    features.data?.manualSend === true &&
    features.data?.connections === true &&
    connection.data?.verifiedConnected === true &&
    !features.isError &&
    !connection.isError;
  let readinessMessage = localize('com_ui_whatsapp_send_unavailable');
  if (features.isError || connection.isError) readinessMessage = localize('com_ui_whatsapp_error');
  else if (features.isLoading || (features.data?.connections === true && connection.isLoading))
    readinessMessage = localize('com_ui_loading');
  else if (features.data?.connections === true && connection.data?.verifiedConnected === false)
    readinessMessage = localize('com_ui_whatsapp_send_connection_required');
  useEffect(() => {
    if (nativeReply) return;
    if (!valid || !props.conversationId || !props.messageId || props.conversationId === 'new') {
      setStorageBlocked(true);
      setApprovalChecked(true);
      return;
    }
    const controller = new AbortController();
    const query = new URLSearchParams({
      conversationId: props.conversationId,
      assistantMessageId: props.messageId,
    });
    void (async () => {
      try {
        const raw = await request.get(
          `${whatsappAccountUrl(accountId)}/approved-replies?${query.toString()}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const server = serverApprovalSchema.parse(raw);
        if (
          server.conversationId !== props.conversationId ||
          server.assistantMessageId !== props.messageId
        )
          throw new Error('WHATSAPP_APPROVAL_RESPONSE_INVALID');
        const restored = restoredApproval(
          server,
          source.userId,
          accountId,
          source.chats,
          initialRecord.record,
        );
        if (!writeApproval(restored)) setStorageBlocked(true);
        setApproval(restored);
        setHistorical(true);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (
          !isApprovalNotFound(error) ||
          initialRecord.blocked ||
          initialRecord.record ||
          props.recoveredFromStorage
        ) {
          setStorageBlocked(true);
          setApprovalError('WHATSAPP_APPROVAL_CHECK_FAILED');
        }
      } finally {
        if (!controller.signal.aborted) setApprovalChecked(true);
      }
    })();
    return () => controller.abort();
  }, [
    accountId,
    initialRecord,
    nativeReply,
    props.conversationId,
    props.messageId,
    props.recoveredFromStorage,
    source,
    valid,
  ]);
  const recipientsReady = source.chats
    .filter((chat) => selected.has(referenceKey(chat)))
    .every((chat) => eligibleRecipients[referenceKey(chat)] === true);

  const onOutcome = useCallback(
    (key: string, outcome: RecipientOutcome) => {
      const latest = readApproval(source.userId, props.conversationId, props.messageId);
      if (latest.blocked || !latest.record) {
        setStorageBlocked(true);
        return;
      }
      const index = latest.record.outcomes.findIndex((item) => item.chatKey === key);
      if (index < 0) {
        setStorageBlocked(true);
        return;
      }
      const previous = latest.record.outcomes[index];
      if (
        previous.status === 'acknowledged' ||
        (previous.status === 'rejected' && outcome.status !== 'acknowledged') ||
        (previous.status === outcome.status && previous.requestId === outcome.requestId)
      )
        return;
      const outcomes = latest.record.outcomes.map((item, position) =>
        position === index ? outcome : item,
      );
      const updated: Approval = { ...latest.record, outcomes };
      if (!writeApproval(updated)) {
        setStorageBlocked(true);
        return;
      }
      setApproval(updated);
    },
    [source.userId, props.conversationId, props.messageId],
  );

  const checkStoredOutcome = async (chat: WhatsAppChatReference, outcome: RecipientOutcome) => {
    if (!outcome.requestId || checking || !z.string().uuid().safeParse(outcome.requestId).success)
      return;
    const controller = new AbortController();
    statusController.current = controller;
    setChecking(outcome.chatKey);
    setStatusCheckFailed(false);
    setStatusCheckError(null);
    try {
      const raw = await request.get(
        `${whatsappAccountUrl(chat.accountId)}/sends/${encodeURIComponent(outcome.requestId)}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const status = sendStatusSchema.parse(raw);
      if (
        status.accountId !== chat.accountId ||
        status.chatId !== chat.chatId ||
        status.clientRequestId !== outcome.requestId
      )
        throw new Error('WHATSAPP_SEND_RESPONSE_INVALID');
      let storedStatus: RecipientOutcome['status'] = 'uncertain';
      if (status.status === 'sent') storedStatus = 'acknowledged';
      else if (status.status === 'rejected') storedStatus = 'rejected';
      onOutcome(outcome.chatKey, {
        chatKey: outcome.chatKey,
        requestId: outcome.requestId,
        status: storedStatus,
      });
    } catch {
      // A failed status read never authorizes a retry or changes the stored outcome.
      if (!controller.signal.aborted) {
        setStatusCheckFailed(true);
        setStatusCheckError('WHATSAPP_SEND_STATUS_UNKNOWN');
      }
    } finally {
      if (!controller.signal.aborted) setChecking(null);
      statusController.current = null;
    }
  };

  const approve = async () => {
    if (
      approvalStarted.current ||
      approval ||
      props.recoveredFromStorage ||
      !approvalChecked ||
      registering ||
      storageBlocked ||
      !ready ||
      !recipientsReady ||
      !draft.trim() ||
      draft.length > 10000
    )
      return;
    const recipients = source.chats.filter((chat) => selected.has(referenceKey(chat)));
    if (recipients.length === 0) return;
    approvalStarted.current = true;
    setRegistering(true);
    let server: ServerApproval;
    try {
      const raw = await request.post(`${whatsappAccountUrl(accountId)}/approved-replies`, {
        conversationId: props.conversationId,
        assistantMessageId: props.messageId,
        text: draft,
        recipients: recipients.map((chat) => chat.chatId),
        references: source.references,
      });
      server = serverApprovalSchema.parse(raw);
      if (
        server.conversationId !== props.conversationId ||
        server.assistantMessageId !== props.messageId ||
        server.text !== draft ||
        server.recipients.length !== recipients.length ||
        server.recipients.some((chatId, index) => chatId !== recipients[index].chatId) ||
        !sameReferences(server.references, source.references) ||
        server.sends.length !== 0
      )
        throw new Error('WHATSAPP_APPROVAL_RESPONSE_INVALID');
    } catch {
      setStorageBlocked(true);
      setApprovalError('WHATSAPP_APPROVAL_REGISTER_FAILED');
      setRegistering(false);
      return;
    }
    const snapshot: Approval = Object.freeze({
      version: 1,
      approvalId: server.approvalId,
      userId: source.userId,
      conversationId: props.conversationId,
      messageId: props.messageId,
      text: draft,
      recipients: Object.freeze(recipients.map((chat) => Object.freeze({ ...chat }))),
      references: Object.freeze(
        server.references.map((reference) => Object.freeze({ ...reference })),
      ),
      outcomes: Object.freeze(
        recipients.map((chat) =>
          Object.freeze({ chatKey: referenceKey(chat), status: 'reserved' as const }),
        ),
      ),
    });
    if (!writeApproval(snapshot)) {
      setStorageBlocked(true);
      setRegistering(false);
      return;
    }
    setApproval(snapshot);
    setRegistering(false);
  };

  const displayReferences = approval?.references ?? source.references;
  const displayChats = approval?.recipients ?? source.chats;

  if (nativeReply)
    return (
      <Dialog open onOpenChange={(open) => !open && props.onDismiss()}>
        <DialogContent showCloseButton={false} className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{localize('com_ui_whatsapp_reply')}</DialogTitle>
            <DialogDescription>{localize('com_ui_whatsapp_native_reply')}</DialogDescription>
          </DialogHeader>
          <Button type="button" variant="outline" onClick={props.onDismiss}>
            {localize('com_ui_close')}
          </Button>
        </DialogContent>
      </Dialog>
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onDismiss();
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{localize('com_ui_whatsapp_reply')}</DialogTitle>
            <Button type="button" variant="ghost" size="sm" onClick={props.onDismiss}>
              {localize('com_ui_close')}
            </Button>
          </div>
          <DialogDescription>{localize('com_ui_whatsapp_message')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 px-6 pb-4 text-sm">
          <Textarea
            value={approval?.text ?? draft}
            disabled={!!approval}
            maxLength={10000}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={localize('com_ui_whatsapp_message')}
          />
          {displayReferences.length > 0 && (
            <div>
              <p className="text-text-secondary text-xs font-medium">
                {localize('com_ui_leaf_selected_work_references')}
              </p>
              <ul className="space-y-1">
                {displayReferences.map((reference) => (
                  <li key={referenceKey(reference)} className="text-text-primary break-words">
                    {localize(workTypeLabel(reference))} #{reference.id}: {reference.label} ·{' '}
                    {localize('com_ui_leaf_group_id', { id: reference.groupId })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <fieldset disabled={!!approval || !valid} className="space-y-2">
            <legend className="text-text-secondary text-xs font-medium">
              {localize('com_ui_leaf_reply_recipients')}
            </legend>
            {displayChats.map((chat) => {
              const key = referenceKey(chat);
              return (
                <label key={key} className="text-text-primary flex items-start gap-2">
                  <Checkbox
                    checked={historical || selected.has(key)}
                    disabled={!!approval || !valid}
                    onCheckedChange={(checked) => {
                      setEligibleRecipients((current) => {
                        const next = { ...current };
                        delete next[key];
                        return next;
                      });
                      setSelected((current) => {
                        const next = new Set(current);
                        if (checked === true) next.add(key);
                        else next.delete(key);
                        return next;
                      });
                    }}
                    aria-label={`${chat.label}, ${localize('com_ui_leaf_whatsapp_account', { id: chat.accountId })}, ${localize('com_ui_leaf_whatsapp_chat', { id: chat.chatId })}`}
                  />
                  <span className="min-w-0 break-words">
                    {chat.label}
                    <span className="text-text-secondary block text-xs break-all">
                      {localize('com_ui_leaf_whatsapp_account', { id: chat.accountId })} ·{' '}
                      {localize('com_ui_leaf_whatsapp_chat', { id: chat.chatId })}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {!approval &&
            valid &&
            source.chats
              .filter((chat) => selected.has(referenceKey(chat)))
              .map((chat) => (
                <RecipientPreflight
                  key={referenceKey(chat)}
                  userId={source.userId}
                  chat={chat}
                  onEligibility={onEligibility}
                />
              ))}
          {!approval &&
            source.chats
              .filter((chat) => selected.has(referenceKey(chat)))
              .map((chat) => (
                <div
                  key={referenceKey(chat)}
                  className="border-border-light text-text-primary rounded-lg border p-3"
                >
                  <p>{localize('com_ui_whatsapp_forward_to', { name: chat.label })}</p>
                  <p className="text-text-secondary text-xs break-all">
                    {localize('com_ui_leaf_whatsapp_account', { id: chat.accountId })} ·{' '}
                    {localize('com_ui_leaf_whatsapp_chat', { id: chat.chatId })}
                  </p>
                </div>
              ))}
          {!valid && <p role="alert">{localize('com_ui_whatsapp_send_unavailable')}</p>}
          {storageBlocked && <p role="alert">{localize('com_ui_whatsapp_send_unavailable')}</p>}
          {approvalError && <p role="alert">{localize('com_ui_whatsapp_error')}</p>}
          {statusCheckFailed && <p role="alert">{localize('com_ui_whatsapp_send_error')}</p>}
          {statusCheckError && <p role="alert">{localize('com_ui_whatsapp_error')}</p>}
          {valid && (!access || !canCreate) && (
            <p role="alert">{localize('com_ui_leaf_feature_denied')}</p>
          )}
          {valid && access && canCreate && !ready && (
            <p role={features.isError || connection.isError ? 'alert' : 'status'}>
              {readinessMessage}
            </p>
          )}
          {!approval && (
            <Button
              type="button"
              disabled={
                storageBlocked ||
                props.recoveredFromStorage ||
                !approvalChecked ||
                registering ||
                !ready ||
                !recipientsReady ||
                !draft.trim() ||
                draft.length > 10000 ||
                selected.size === 0
              }
              onClick={approve}
            >
              {localize('com_ui_leaf_agree_and_send')}
            </Button>
          )}
          {approval && historical && (
            <ul className="space-y-2" aria-label={localize('com_ui_whatsapp_send_uncertain')}>
              {approval.recipients.map((chat, index) => {
                const outcome = approval.outcomes[index];
                return (
                  <li
                    key={referenceKey(chat)}
                    className="border-border-light space-y-1 border-t pt-2 text-sm"
                  >
                    <p className="text-text-primary break-words">{chat.label}</p>
                    <p className="text-text-secondary text-xs break-all">
                      {localize('com_ui_leaf_whatsapp_account', { id: chat.accountId })} ·{' '}
                      {localize('com_ui_leaf_whatsapp_chat', { id: chat.chatId })}
                    </p>
                    <p role="status">{localize(historicalStatusKey(outcome.status))}</p>
                    {outcome.requestId && (
                      <code className="text-text-secondary text-xs break-all">
                        {outcome.requestId}
                      </code>
                    )}
                    {outcome.requestId &&
                      outcome.status !== 'acknowledged' &&
                      outcome.status !== 'rejected' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={checking !== null}
                          onClick={() => void checkStoredOutcome(chat, outcome)}
                        >
                          {localize('com_ui_whatsapp_send_check')}
                        </Button>
                      )}
                  </li>
                );
              })}
            </ul>
          )}
          {approval && !historical && (
            <ul className="space-y-2" aria-label={localize('com_ui_whatsapp_send_pending')}>
              {approval.recipients.map((chat) => (
                <RecipientStatus
                  key={referenceKey(chat)}
                  approval={approval}
                  chat={chat}
                  enabled={ready}
                  claimed={claimed}
                  onOutcome={onOutcome}
                />
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
