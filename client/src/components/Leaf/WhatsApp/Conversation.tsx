import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import * as Ariakit from '@ariakit/react';
import { useMutation } from '@tanstack/react-query';
import { MutationKeys, request } from 'librechat-data-provider';
import {
  ArrowDown,
  ArrowLeft,
  Forward,
  Phone,
  Ellipsis,
  Reply,
  Search,
  Share2,
  Send,
  Trash2,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
  Textarea,
  useToastContext,
} from '@librechat/client';
import type { WhatsAppChat, WhatsAppFailedSend } from 'librechat-data-provider';
import type {
  WhatsAppCall,
  WhatsAppMessage,
} from '../../../../../packages/data-provider/src/whatsapp';
import type { WhatsAppUploadResult } from '../../../../../packages/data-provider/src/whatsappSend';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
  useWhatsAppOwnerScope,
  whatsappAccountUrl,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  useWhatsAppAcknowledgedMessages,
  useWhatsAppTimeline,
  whatsappAcknowledgedMessagesQueryKey,
} from '~/data-provider/Leaf/whatsapp';
import {
  editMentionText,
  emptyMentionDraft,
  hasVisibleMention,
  selectMentionMembers,
} from './composerMentions';
import { useWhatsAppGroupInfo, useWhatsAppQuotedMessage } from '~/data-provider/Leaf/whatsappGroup';
import { useWhatsAppForwardPreview, useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { whatsappAgentShareCompletionAtom } from '~/data-provider/Leaf/whatsappAgentShare';
import { FilePicker, FileStrip, MemberSelector, ReplyStrip } from './ComposerControls';
import { useWhatsAppFailedSends } from '~/data-provider/Leaf/whatsappFailures';
import { useWhatsAppUpload } from '~/data-provider/Leaf/whatsappUpload';
import { useWhatsAppAvatars } from '~/data-provider/Leaf/whatsappAvatars';
import AgentShareCompletionDialog from './AgentShareCompletionDialog';
import { getWhatsAppConnectionDisplay } from './connectionStatus';
import SettingsDialog from '~/components/Nav/Settings/Dialog';
import ShareWithAgentDialog from './ShareWithAgentDialog';
import { isWhatsAppSessionInvalid } from './errors';
import { groupPhotoMessages } from './photoGroups';
import useLocalize from '~/hooks/useLocalize';
import Text, { hasSourceURL } from './Text';
import MessageSearch from './MessageSearch';
import ReadPosition from './ReadPosition';
import QuoteImage from './QuoteImage';
import ForwardDialog from './Forward';
import PhotoAlbum from './PhotoAlbum';
import GroupInfo from './GroupInfo';
import Status from './Status';
import Record from './Record';
import Media from './Media';

type ComposerProps = {
  userId: string;
  accountId: string;
  chatId: string;
  openSettings?: () => void;
  reply?: WhatsAppMessage;
  cancelReply?: () => void;
};

function RejectedMessage({
  attempt,
  send,
  ready,
  onRefused,
  allowDismiss = true,
}: {
  attempt: ReturnType<typeof useWhatsAppSend>['rejectedHistory'][number];
  send: ReturnType<typeof useWhatsAppSend>;
  ready: boolean;
  onRefused: () => void;
  allowDismiss?: boolean;
}) {
  const localize = useLocalize();
  const rejected = attempt.input;
  return (
    <div
      role="group"
      aria-label={localize('com_ui_whatsapp_send_rejected')}
      className="border-border-medium bg-surface-primary rounded-theme-surface max-w-full space-y-2 border p-3 text-sm"
    >
      <p className="text-text-secondary">{localize('com_ui_whatsapp_send_rejected')}</p>
      {rejected.text && <p className="break-words whitespace-pre-wrap">{rejected.text}</p>}
      {rejected.attachmentDisplay && (
        <p className="text-text-secondary break-all">{rejected.attachmentDisplay.filename}</p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!ready || send.isLoading || !send.canRetryRejected(rejected.clientRequestId)}
          onClick={() => {
            if (!send.retryRejected(rejected.clientRequestId).accepted) onRefused();
          }}
        >
          {localize('com_ui_retry')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={send.isLoading || !allowDismiss}
          onClick={() => send.dismissRejected(rejected.clientRequestId)}
        >
          {localize('com_ui_delete')}
        </Button>
      </div>
    </div>
  );
}

function SavedRejectedMessage({
  failure,
  userId,
  accountId,
  send,
  dismiss,
}: {
  failure: WhatsAppFailedSend;
  userId: string;
  accountId: string;
  send: ReturnType<typeof useWhatsAppSend>;
  dismiss: (id: string) => Promise<unknown>;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const upload = useWhatsAppUpload(userId, accountId, failure.chatId);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [forwardVerified, setForwardVerified] = useState(false);
  const showError = () =>
    showToast({
      message: localize('com_ui_whatsapp_send_error'),
      status: 'error',
    });
  const retry = async () => {
    if (
      busy ||
      failure.retryPending ||
      failure.attachmentRetryUnavailable ||
      (failure.hasAttachment && !file) ||
      (failure.forward && !forwardVerified)
    )
      return;
    setBusy(true);
    try {
      const receipt = file ? await upload.upload(file) : undefined;
      if (!send.retrySaved(failure, receipt).accepted) showError();
    } catch {
      showError();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="group"
      aria-label={localize(
        failure.retryPending ? 'com_ui_whatsapp_send_pending' : 'com_ui_whatsapp_send_rejected',
      )}
      className="border-border-medium bg-surface-primary rounded-theme-surface max-w-full space-y-2 border p-3 text-sm"
    >
      <p className="text-text-secondary">
        {localize(
          failure.retryPending
            ? 'com_ui_whatsapp_send_uncertain_compact'
            : 'com_ui_whatsapp_send_rejected',
        )}
      </p>
      {failure.text && <p className="break-words whitespace-pre-wrap">{failure.text}</p>}
      {failure.forward && (
        <FailedForwardSource
          userId={userId}
          accountId={accountId}
          forward={failure.forward}
          onVerified={setForwardVerified}
        />
      )}
      {failure.attachmentFilename && (
        <p className="text-text-secondary break-all">{failure.attachmentFilename}</p>
      )}
      {failure.attachmentRetryUnavailable && (
        <p>{localize('com_ui_whatsapp_attachment_retry_unavailable')}</p>
      )}
      {failure.hasAttachment && !failure.retryPending && !failure.attachmentRetryUnavailable && (
        <label className="block">
          <span>{localize('com_ui_whatsapp_retry_original_file')}</span>
          <input
            type="file"
            className="block max-w-full text-sm"
            onChange={(event) => setFile(event.target.files?.[0])}
          />
        </label>
      )}
      <div className="flex gap-2">
        {!failure.retryPending && !failure.attachmentRetryUnavailable && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={
              !send.active ||
              send.isLoading ||
              busy ||
              (failure.hasAttachment && !file) ||
              (!!failure.forward && !forwardVerified)
            }
            onClick={() => void retry()}
          >
            {localize('com_ui_retry')}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy || send.isLoading}
          onClick={() => void dismiss(failure.clientRequestId).catch(showError)}
        >
          {localize('com_ui_delete')}
        </Button>
      </div>
    </div>
  );
}

function FailedForwardSource({
  userId,
  accountId,
  forward,
  onVerified,
}: {
  userId: string;
  accountId: string;
  forward: NonNullable<WhatsAppFailedSend['forward']>;
  onVerified: (verified: boolean) => void;
}) {
  const localize = useLocalize();
  const source = useWhatsAppForwardPreview(userId, accountId, forward.chatId, forward.messageId);
  const verified = source.data?.previewFingerprint === forward.previewFingerprint;
  useEffect(() => {
    onVerified(verified);
    return () => onVerified(false);
  }, [onVerified, verified]);
  return (
    <div className="text-text-secondary">
      <p>{localize('com_ui_whatsapp_forwarded')}</p>
      {verified && source.data?.message.text && (
        <p className="break-words whitespace-pre-wrap">{source.data.message.text}</p>
      )}
      {!source.isLoading && !verified && (
        <p>{localize('com_ui_whatsapp_forward_original_changed')}</p>
      )}
    </div>
  );
}

export function Composer(props: ComposerProps) {
  const send = useWhatsAppSend(props.userId, props.accountId, props.chatId);
  return <ComposerBody {...props} send={send} />;
}

function ComposerBody({
  userId,
  accountId,
  chatId,
  reply,
  cancelReply,
  send,
  showRejected = true,
}: ComposerProps & {
  send: ReturnType<typeof useWhatsAppSend>;
  showRejected?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const id = useId();
  const [draft, setDraft] = useState(emptyMentionDraft);
  const { text, mentions } = draft;
  const [file, setFile] = useState<File>();
  const [voice, setVoice] = useState(false);
  const [staged, setStaged] = useState<{
    file: File;
    result: WhatsAppUploadResult;
  }>();
  const [uploadError, setUploadError] = useState<Error>();
  const [sendRefused, setSendRefused] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const lastNotice = useRef('');
  const features = useWhatsAppFeatures(userId);
  const connection = useWhatsAppConnection(userId, accountId, features.data?.connections === true);
  const upload = useWhatsAppUpload(userId, accountId, chatId);
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const group = useWhatsAppGroupInfo(userId, accountId, chatId, mentions.length > 0);
  const operationIdentity = JSON.stringify([userId, accountId, chatId, scope.session.generation]);
  const operation = useMemo(
    () => ({
      identity: operationIdentity,
      retired: false,
      version: 0,
      busy: false,
    }),
    [operationIdentity],
  );
  const replyTo = useMemo(
    () =>
      reply && reply.chatId === chatId && reply.id.trim()
        ? {
            messageId: reply.id,
            ...(reply.senderId ? { senderId: reply.senderId } : {}),
          }
        : undefined,
    [reply, chatId],
  );
  const options = {
    ...(replyTo ? { replyTo } : {}),
    ...(mentions.length ? { mentions } : {}),
    ...(file && staged?.file === file
      ? {
          attachment: {
            uploadId: staged.result.uploadId,
            ...(voice ? { voice: true as const } : {}),
          },
        }
      : {}),
  };
  const disconnected =
    getWhatsAppConnectionDisplay(connection.data, {
      loading: connection.isLoading,
      error: connection.isError,
    }) === 'disconnected';
  const unavailable = features.data?.manualSend !== true;
  const knownUnavailable = features.data?.manualSend === false;
  const pending =
    send.isLoading ||
    upload.isLoading ||
    features.isLoading ||
    (features.data?.connections === true && connection.isLoading);
  useEffect(() => {
    const acknowledged = send.acknowledgedInput;
    if (
      !acknowledged ||
      text !== acknowledged.text ||
      JSON.stringify(replyTo) !== JSON.stringify(acknowledged.replyTo) ||
      JSON.stringify([...mentions].sort()) !==
        JSON.stringify([...(acknowledged.mentions ?? [])].sort()) ||
      (file ? staged?.result.uploadId : undefined) !== acknowledged.attachment?.uploadId
    )
      return;
    setDraft(emptyMentionDraft());
    setFile(undefined);
    setVoice(false);
    setStaged(undefined);
    cancelReply?.();
  }, [send.acknowledgedInput, text, replyTo, mentions, file, staged, cancelReply]);
  useEffect(() => {
    const rejected = send.confirmedRejectedAttempt?.input;
    if (
      !rejected ||
      text !== rejected.text ||
      JSON.stringify(replyTo) !== JSON.stringify(rejected.replyTo) ||
      JSON.stringify([...mentions].sort()) !==
        JSON.stringify([...(rejected.mentions ?? [])].sort()) ||
      (file ? staged?.result.uploadId : undefined) !== rejected.attachment?.uploadId
    )
      return;
    setDraft(emptyMentionDraft());
    setFile(undefined);
    setVoice(false);
    setStaged(undefined);
    setUploadError(undefined);
    cancelReply?.();
  }, [send.confirmedRejectedAttempt, text, replyTo, mentions, file, staged, cancelReply]);
  useEffect(() => {
    setDraft(emptyMentionDraft());
    setFile(undefined);
    setVoice(false);
    setStaged(undefined);
    setUploadError(undefined);
  }, [userId, accountId, chatId, scope.session.generation, send.active]);
  useEffect(() => {
    operation.retired = false;
    return () => {
      operation.retired = true;
      operation.version += 1;
    };
  }, [operation]);
  useEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${input.current.scrollHeight}px`;
  }, [text]);
  const queryError =
    features.error || (isWhatsAppSessionInvalid(connection.error) ? connection.error : undefined);
  const invalidReply = !!reply && !replyTo;
  const unsupportedMentions = !!file && mentions.length > 0;
  const invalidVoice = voice && (!!text.trim() || !!replyTo || mentions.length > 0);
  const invalidMentions =
    mentions.length > 0 &&
    (!group.data ||
      !mentions.every(
        (id) =>
          hasVisibleMention(text, id) &&
          group.data?.participants.some((member) => member.id === id),
      ));
  const ready =
    send.active &&
    send.errorCode !== 'SESSION_INVALID' &&
    !pending &&
    connection.data?.verifiedConnected === true &&
    connection.data.desiredRunning === true &&
    !queryError &&
    !unavailable &&
    !invalidReply &&
    !invalidVoice &&
    !unsupportedMentions &&
    !invalidMentions;
  const canSendDraft =
    ready &&
    (!send.unresolved ||
      (file && staged?.file !== file) ||
      send.canSendNew(text, options, file ? staged?.result : undefined));
  const hasComposerContent = !!text.trim() || !!file;
  const selectFile = (selected: File) => {
    if (!send.active || send.isLoading || upload.isLoading || file || operation.busy) return;
    setSendRefused(false);
    setFile(selected);
    setVoice(false);
    setUploadError(undefined);
  };
  const removeFile = () => {
    if (!send.active || send.isLoading) return;
    operation.version += 1;
    operation.busy = false;
    upload.cancel();
    setFile(undefined);
    setVoice(false);
    setStaged(undefined);
    setUploadError(undefined);
    setSendRefused(false);
  };
  const submit = async () => {
    if (!canSendDraft || operation.retired || operation.busy || (!text.trim() && !file)) return;
    operation.busy = true;
    const version = ++operation.version;
    try {
      const stagedExpired =
        !!file && staged?.file === file && Date.parse(staged.result.expiresAt) <= Date.now();
      let attachment = stagedExpired ? undefined : options.attachment;
      let uploadReceipt =
        !stagedExpired && file && staged?.file === file ? staged.result : undefined;
      if (stagedExpired) setStaged(undefined);
      if (file && (staged?.file !== file || stagedExpired)) {
        const result = await upload.upload(file);
        scope.check();
        if (operation.retired || operation.version !== version) return;
        setStaged({ file, result });
        attachment = {
          uploadId: result.uploadId,
          ...(voice ? { voice: true as const } : {}),
        };
        uploadReceipt = result;
      }
      if (operation.retired || operation.version !== version) return;
      scope.check();
      setUploadError(undefined);
      const content = { ...options, ...(attachment ? { attachment } : {}) };
      const decision = send.unresolved
        ? send.sendNew(text, content, uploadReceipt)
        : send.send(text, content, uploadReceipt);
      setSendRefused(!decision.accepted);
    } catch (error) {
      if (!operation.retired && operation.version === version)
        setUploadError(error instanceof Error ? error : new Error('WHATSAPP_UPLOAD_FAILED'));
    } finally {
      if (operation.version === version) operation.busy = false;
    }
  };
  let feedback = '';
  let alert = false;
  if (send.errorCode === 'SESSION_INVALID') {
    feedback = localize('com_ui_whatsapp_session_required');
    alert = true;
  } else if (disconnected) {
    feedback = localize('com_ui_whatsapp_send_connection_required');
  } else if (!send.active) {
    feedback = localize('com_ui_leaf_session_locked');
    alert = true;
  } else if (upload.isLoading) {
    feedback = localize('com_ui_whatsapp_upload_pending');
  } else if (uploadError) {
    feedback = localize('com_ui_whatsapp_upload_failed');
    alert = true;
  } else if (sendRefused) {
    feedback = localize('com_ui_whatsapp_send_error');
    alert = true;
  } else if (invalidMentions) {
    feedback = localize('com_ui_whatsapp_mentions_unavailable');
    alert = true;
  } else if (unsupportedMentions) {
    feedback = localize('com_ui_whatsapp_attachment_mentions_unsupported');
    alert = true;
  } else if (send.isLoading) {
    feedback = localize('com_ui_whatsapp_send_pending');
  } else if (send.errorCode === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN') {
    feedback = localize('com_ui_whatsapp_send_duplicate_blocked');
    alert = true;
  } else if (send.unresolved && send.isError) {
    feedback = localize('com_ui_whatsapp_send_uncertain_compact');
    alert = true;
  } else if (send.data?.status === 'rejected') {
    feedback = localize('com_ui_whatsapp_send_rejected');
    alert = true;
  } else if (queryError) {
    const sessionInvalid = [features.error, connection.error].some(isWhatsAppSessionInvalid);
    feedback = localize(
      sessionInvalid
        ? 'com_ui_whatsapp_session_required'
        : 'com_ui_whatsapp_send_service_unavailable',
    );
    alert = true;
  } else if (knownUnavailable) {
    feedback = localize('com_ui_whatsapp_send_unavailable');
  } else if (send.confirmedRejectedAttempt) {
    feedback = '';
  } else if (send.error) {
    feedback = localize('com_ui_whatsapp_send_error');
    alert = true;
  } else if (pending) {
    feedback = localize('com_ui_loading');
  }
  const shouldNotify = !!feedback && !pending && (!!alert || disconnected || knownUnavailable);
  const notificationKey = shouldNotify
    ? `${operationIdentity}:${send.data?.clientRequestId ?? send.errorCode ?? feedback}`
    : '';
  useEffect(() => {
    if (!notificationKey) {
      lastNotice.current = '';
      return;
    }
    if (lastNotice.current === notificationKey) return;
    lastNotice.current = notificationKey;
    showToast({ message: feedback, status: 'error' });
  }, [feedback, notificationKey, showToast]);
  return (
    <form
      className="relative space-y-1"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        selectFile(event.dataTransfer.files[0]);
      }}
      onPaste={(event) => {
        const image = Array.from(event.clipboardData.files).find((candidate) =>
          candidate.type.startsWith('image/'),
        );
        if (!image) return;
        event.preventDefault();
        selectFile(image);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {showRejected &&
        send.rejectedHistory.map((attempt) => (
          <RejectedMessage
            key={attempt.input.clientRequestId}
            attempt={attempt}
            send={send}
            ready={ready}
            onRefused={() => setSendRefused(true)}
          />
        ))}
      {reply && reply.chatId === chatId && (
        <ReplyStrip
          message={reply}
          cancel={() => cancelReply?.()}
          disabled={!send.active || pending}
        />
      )}
      {file && (
        <FileStrip file={file} remove={removeFile} disabled={!send.active || send.isLoading} />
      )}
      {mentions.length > 0 && (
        <div className="flex flex-wrap gap-1 px-2 text-xs">
          {mentions.map((memberId) => (
            <Button
              key={memberId}
              variant="ghost"
              size="xs"
              className="max-w-full"
              disabled={!send.active || pending}
              aria-label={localize('com_ui_whatsapp_mention_remove', {
                member: memberId,
              })}
              onClick={() =>
                setDraft((current) =>
                  selectMentionMembers(
                    current,
                    current.mentions.filter((id) => id !== memberId),
                  ),
                )
              }
            >
              <span className="min-w-0 truncate">@{memberId}</span>
              <X aria-hidden="true" className="size-3" />
            </Button>
          ))}
        </div>
      )}
      <Label htmlFor={`${id}-message`} className="sr-only">
        {localize('com_ui_whatsapp_message')}
      </Label>
      <div className="border-border-medium bg-surface-primary rounded-theme-surface flex items-end gap-2 border p-1">
        <FilePicker
          userId={userId}
          select={selectFile}
          disabled={!send.active || send.isLoading || upload.isLoading || !!file || operation.busy}
        />
        {chatId.endsWith('@g.us') && (
          <MemberSelector
            userId={userId}
            accountId={accountId}
            chatId={chatId}
            selected={mentions}
            onChange={(ids) => setDraft((current) => selectMentionMembers(current, ids))}
            disabled={!ready || voice}
          />
        )}
        <Textarea
          id={`${id}-message`}
          ref={input}
          rows={1}
          className="max-h-32 min-h-10 min-w-0 flex-1 overflow-y-auto"
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          value={text}
          onChange={(event) => {
            const value = event.target.value;
            setSendRefused(false);
            setDraft((current) => editMentionText(current, value));
          }}
          disabled={!send.active || voice}
          placeholder={localize('com_ui_whatsapp_message_placeholder')}
        />
        {hasComposerContent ? (
          <Button
            type="submit"
            size="icon"
            aria-label={localize('com_ui_whatsapp_send')}
            disabled={!canSendDraft}
          >
            <Send aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <Record
            ownerKey={operationIdentity}
            disabled={!ready || !!file || !!text.trim() || !!reply || mentions.length > 0}
            onConfirm={(recording) => {
              scope.check();
              if (
                !ready ||
                file ||
                operation.retired ||
                operation.busy ||
                text.trim() ||
                reply ||
                mentions.length
              )
                throw new Error('WHATSAPP_RECORD_SCOPE_CHANGED');
              setFile(recording);
              setVoice(true);
              setUploadError(undefined);
            }}
          />
        )}
      </div>
    </form>
  );
}

export function Message({
  message,
  mediaOwner,
  album,
  quotedMessage,
  onQuote,
  onReply,
  onForward,
  onShareAttachment,
  onDelete,
  onExpand,
}: {
  message: WhatsAppMessage;
  mediaOwner?: {
    userId: string;
    accountId: string;
    transcriptionEnabled?: boolean;
  };
  album?: WhatsAppMessage[];
  quotedMessage?: WhatsAppMessage;
  onQuote?: (messageId: string) => void;
  onReply?: (message: WhatsAppMessage) => void;
  onForward?: (message: WhatsAppMessage) => void;
  onShareAttachment?: (message: WhatsAppMessage) => void;
  onDelete?: (message: WhatsAppMessage) => void;
  onExpand?: () => void;
}) {
  const localize = useLocalize();
  const actionsStore = Ariakit.usePopoverStore({ placement: 'bottom-start' });
  const timestamp = new Date(message.timestamp);
  const quotePrefix =
    message.replyTo &&
    quotedMessage?.chatId === message.chatId &&
    quotedMessage.id === message.replyTo.messageId &&
    quotedMessage.text !== undefined &&
    quotedMessage.text.trim().length > 0
      ? `> ${quotedMessage.text}\n`
      : undefined;
  const sourceBodyText =
    quotePrefix !== undefined && message.text?.startsWith(quotePrefix)
      ? message.text.slice(quotePrefix.length)
      : message.text;
  const quotedBodyText =
    quotedMessage?.replyTo && quotedMessage.replyText !== undefined
      ? quotedMessage.replyText
      : quotedMessage?.text;
  const bodyText =
    message.replyTo && message.replyText !== undefined
      ? (message.replyText ?? undefined)
      : sourceBodyText;
  const compactAudio = message.media?.type === 'audio';
  const bodyHasURL = useMemo(() => hasSourceURL(bodyText), [bodyText]);
  const showSender = !message.fromMe && message.chatId.endsWith('@g.us');
  const senderId =
    message.senderId !== message.chatId && message.senderId?.trim() ? message.senderId : undefined;
  const sender = message.senderName?.trim() ? message.senderName : senderId;
  const retrievable =
    mediaOwner &&
    message.media &&
    ['image', 'audio', 'video', 'gif', 'sticker', 'document'].includes(message.media.type);
  const albumView =
    album && album.length > 1 && mediaOwner ? (
      <PhotoAlbum messages={album} {...mediaOwner} />
    ) : null;
  const footer = (
    <div className="flex items-center justify-end gap-1">
      <time
        dateTime={message.timestamp}
        title={timestamp.toLocaleString('en')}
        className="text-text-secondary block text-right text-xs leading-4"
      >
        {timestamp.toLocaleTimeString('en', {
          hour: '2-digit',
          minute: '2-digit',
        })}
      </time>
    </div>
  );
  const actions = (onReply || onForward || onShareAttachment || (onDelete && message.fromMe)) && (
    <>
      <Ariakit.PopoverDisclosure
        store={actionsStore}
        aria-label={localize('com_ui_whatsapp_message_actions')}
        className="bg-surface-primary text-text-secondary hover:bg-surface-hover focus-visible:ring-text-primary rounded-theme-control absolute -top-2 -right-2 flex size-6 items-center justify-center focus-visible:ring-2 focus-visible:outline-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
      >
        <Ellipsis className="size-4" aria-hidden="true" />
      </Ariakit.PopoverDisclosure>
      <Ariakit.Popover
        store={actionsStore}
        portal
        unmountOnHide
        gutter={4}
        className="border-border-medium bg-surface-primary rounded-theme-surface z-50 flex flex-col border p-1 shadow-lg"
      >
        {onForward &&
          (message.media
            ? ['image', 'document'].includes(message.media.type)
            : !!message.text?.trim()) && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={localize('com_ui_whatsapp_forward')}
              className="justify-start"
              onClick={() => {
                actionsStore.hide();
                onForward(message);
              }}
            >
              <Forward aria-hidden="true" className="size-4" />
              {localize('com_ui_whatsapp_forward')}
            </Button>
          )}
        {onReply && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={localize('com_ui_whatsapp_reply')}
            className="justify-start"
            onClick={() => {
              actionsStore.hide();
              onReply(message);
            }}
          >
            <Reply aria-hidden="true" className="size-4" />
            {localize('com_ui_whatsapp_reply')}
          </Button>
        )}
        {onShareAttachment && retrievable && message.media && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={localize('com_ui_whatsapp_share_attachment')}
            className="justify-start"
            onClick={() => {
              actionsStore.hide();
              onShareAttachment(message);
            }}
          >
            <Share2 aria-hidden="true" className="size-4" />
            {localize('com_ui_whatsapp_share_attachment')}
          </Button>
        )}
        {onDelete && message.fromMe && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-start"
            onClick={() => {
              actionsStore.hide();
              onDelete(message);
            }}
          >
            <Trash2 aria-hidden="true" className="size-4" />
            {localize('com_ui_delete')}
          </Button>
        )}
      </Ariakit.Popover>
    </>
  );
  return (
    <article
      aria-label={localize(
        message.fromMe ? 'com_ui_whatsapp_outgoing' : 'com_ui_whatsapp_incoming',
      )}
      className={`group rounded-theme-surface relative w-fit max-w-[90%] min-w-0 space-y-1 px-3 py-2 text-sm leading-5 shadow-sm sm:max-w-[75%] ${message.fromMe ? 'bg-accent-primary/15 rounded-br-theme-control ml-auto' : 'bg-surface-primary rounded-bl-theme-control mr-auto'}`}
    >
      {actions}
      {showSender && (
        <header className="text-text-secondary flex items-center gap-2 text-xs font-semibold">
          <UserRound aria-hidden="true" className="size-4 shrink-0" />
          <span className="break-all">{sender ?? localize('com_ui_whatsapp_sender_missing')}</span>
        </header>
      )}
      {message.forwarded === true && (
        <p className="text-text-secondary flex items-center gap-1 text-xs">
          <Forward aria-hidden="true" className="size-3" />
          {localize('com_ui_whatsapp_forwarded')}
        </p>
      )}
      {message.replyTo && (
        <Button
          variant="ghost"
          size="bare"
          className="w-full flex-col items-start text-left whitespace-normal"
          aria-label={localize('com_ui_whatsapp_quote_open')}
          disabled={!onQuote}
          onClick={() => onQuote?.(message.replyTo!.messageId)}
        >
          <div className="border-accent-primary bg-surface-secondary rounded-theme-control flex w-full items-center gap-2 border-l-2 px-2 py-1">
            <div className="min-w-0 flex-1">
              <span className="text-accent-primary block text-xs font-semibold break-words">
                {quotedMessage?.senderName ||
                  (quotedMessage?.senderId !== message.chatId
                    ? quotedMessage?.senderId
                    : undefined) ||
                  localize('com_ui_whatsapp_quote_preview')}
              </span>
              <span className="text-text-secondary line-clamp-2 text-xs break-words">
                {quotedBodyText ||
                  quotedMessage?.media?.caption ||
                  (quotedMessage?.media?.type === 'image'
                    ? localize('com_ui_whatsapp_media_image')
                    : localize('com_ui_whatsapp_quote_open'))}
              </span>
            </div>
            {quotedMessage?.media?.type === 'image' && mediaOwner && (
              <QuoteImage
                key={JSON.stringify([
                  mediaOwner.userId,
                  mediaOwner.accountId,
                  quotedMessage.chatId,
                  quotedMessage.id,
                ])}
                {...mediaOwner}
                chatId={quotedMessage.chatId}
                messageId={quotedMessage.id}
                filename={quotedMessage.media.filename}
              />
            )}
          </div>
        </Button>
      )}
      {bodyText !== undefined && (
        <Text text={bodyText} preview collapse markdown onExpand={onExpand} />
      )}
      {message.media && (
        <div
          className={
            compactAudio
              ? 'text-text-secondary flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm'
              : 'text-text-secondary space-y-1 text-sm'
          }
        >
          {!retrievable && (
            <p>
              {localize('com_ui_whatsapp_attachment', {
                type: message.media.type,
              })}
            </p>
          )}
          {message.media.caption !== undefined &&
            message.media.caption !== bodyText &&
            (compactAudio ? (
              <div className="w-full min-w-0">
                <Text
                  text={message.media.caption}
                  preview={!bodyHasURL}
                  collapse
                  markdown
                  onExpand={onExpand}
                />
              </div>
            ) : (
              <Text
                text={message.media.caption}
                preview={!bodyHasURL}
                collapse
                markdown
                onExpand={onExpand}
              />
            ))}
          {retrievable && mediaOwner ? (
            albumView || (
              <Media
                {...mediaOwner}
                chatId={message.chatId}
                messageId={message.id}
                mediaType={message.media.type}
                filename={message.media.filename}
                document={message.media.type === 'document' ? message.media : undefined}
              />
            )
          ) : (
            <p>{localize('com_ui_whatsapp_attachment_unavailable')}</p>
          )}
          {!(retrievable && message.media.type === 'document') &&
            (message.media.filename !== undefined || message.media.mimeType !== undefined) && (
              <details className={compactAudio ? 'min-w-0 text-xs' : 'text-xs'}>
                <summary className="cursor-pointer">
                  {localize('com_ui_whatsapp_attachment_details')}
                </summary>
                {message.media.filename !== undefined && (
                  <p className="break-all">{message.media.filename}</p>
                )}
                {message.media.mimeType !== undefined && <p>{message.media.mimeType}</p>}
              </details>
            )}
          {compactAudio && footer}
        </div>
      )}
      {message.text === undefined && message.media === undefined && (
        <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_no_content')}</p>
      )}
      {!compactAudio && footer}
    </article>
  );
}

export function QuotePreview({
  userId,
  accountId,
  chatId,
  messageId,
  close,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  close: () => void;
}) {
  const localize = useLocalize();
  const quote = useWhatsAppQuotedMessage(userId, accountId, chatId, messageId);
  if (!quote.active) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-full max-w-lg overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{localize('com_ui_whatsapp_quote_preview')}</DialogTitle>
            <Button variant="ghost" size="sm" onClick={close}>
              {localize('com_ui_close')}
            </Button>
          </div>
          <DialogDescription>{localize('com_ui_whatsapp_quote_snapshot')}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2 px-6">
          <Status
            loading={quote.isLoading && quote.isFetching}
            error={quote.error}
            retry={() => void quote.refetch()}
          />
          {quote.isError && <p role="status">{localize('com_ui_whatsapp_quote_unavailable')}</p>}
          {quote.data && (
            <ResolvedMessage
              userId={userId}
              accountId={accountId}
              message={quote.data}
              mediaOwner={{ userId, accountId }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Load older quoted messages only when their reply is visible. */
export function ResolvedMessage({
  userId,
  accountId,
  ...props
}: Parameters<typeof Message>[0] & { userId: string; accountId: string }) {
  if (!props.message.replyTo || props.quotedMessage) return <Message {...props} />;
  return <MissingQuoteMessage userId={userId} accountId={accountId} {...props} />;
}

function MissingQuoteMessage({
  userId,
  accountId,
  ...props
}: Parameters<typeof Message>[0] & { userId: string; accountId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const quote = useWhatsAppQuotedMessage(
    userId,
    accountId,
    props.message.chatId,
    visible && !props.quotedMessage ? props.message.replyTo?.messageId : undefined,
  );
  return (
    <div ref={host}>
      <Message {...props} quotedMessage={props.quotedMessage ?? quote.data} />
    </div>
  );
}

export default function Conversation({
  userId,
  accountId,
  chat,
  back,
  live = false,
  avatarEnabled = false,
  mediaEnabled = false,
  transcriptionEnabled = false,
  deleteEnabled = false,
}: {
  userId: string;
  accountId: string;
  chat: WhatsAppChat;
  back: () => void;
  live?: boolean;
  avatarEnabled?: boolean;
  mediaEnabled?: boolean;
  transcriptionEnabled?: boolean;
  deleteEnabled?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const messages = useWhatsAppTimeline(userId, accountId, chat.id, live);
  const avatarQuery = useWhatsAppAvatars(userId, accountId, [chat.id], avatarEnabled);
  const avatar = avatarQuery.data?.get(chat.id);
  const acknowledgedMessages = useWhatsAppAcknowledgedMessages(userId, accountId, chat.id);
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const send = useWhatsAppSend(userId, accountId, chat.id);
  const failures = useWhatsAppFailedSends(userId, accountId, chat.id);
  const { hasNextPage, isFetchingNextPage, isError: failuresError, fetchNextPage } = failures.pages;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !failuresError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, failuresError, fetchNextPage]);
  const [showSettings, setShowSettings] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const [reply, setReply] = useState<WhatsAppMessage>();
  const [forward, setForward] = useState<WhatsAppMessage>();
  const [shareAttachment, setShareAttachment] = useState<WhatsAppMessage>();
  const [shareCompletion, setShareCompletion] = useAtom(whatsappAgentShareCompletionAtom);
  const [deleteMessage, setDeleteMessage] = useState<WhatsAppMessage>();
  const deletionScope = JSON.stringify([userId, accountId, chat.id, scope.session.generation]);
  const [deleted, setDeleted] = useState<{ scope: string; ids: Set<string> }>({
    scope: deletionScope,
    ids: new Set(),
  });
  const deletion = useMutation(
    async ({ message }: { message: WhatsAppMessage; identity: string }) => {
      scope.check();
      const response = await request.post(`${whatsappAccountUrl(accountId)}/delete-message`, {
        chatId: chat.id,
        messageId: message.id,
      });
      if (!response || typeof response !== 'object' || response.success !== true)
        throw new Error('WHATSAPP_DELETE_UNCONFIRMED');
      scope.check();
    },
    {
      mutationKey: [MutationKeys.whatsappDeleteMessage, userId, accountId, chat.id],
      retry: false,
      onSuccess: (_result, { message, identity }) => {
        if (identity !== deletionScope || message.chatId !== chat.id) return;
        setDeleted((current) => ({
          scope: deletionScope,
          ids: new Set([...(current.scope === deletionScope ? current.ids : []), message.id]),
        }));
        setDeleteMessage(undefined);
        void scope.queryClient.invalidateQueries(scope.key);
      },
      onError: () => {
        showToast({
          message: localize('com_ui_whatsapp_delete_failed'),
          status: 'error',
        });
      },
    },
  );
  const [selectedQuote, setSelectedQuote] = useState<string>();
  const listId = useId();
  const isGroup = chat.id.endsWith('@g.us');
  useEffect(() => {
    setReply(undefined);
    setForward(undefined);
    setShareAttachment(undefined);
    setDeleteMessage(undefined);
    setSelectedQuote(undefined);
    setShowSearch(false);
  }, [userId, accountId, chat.id, scope.active, scope.session.generation]);
  const viewport = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLOListElement>(null);
  const nearBottom = useRef(true);
  const anchor = useRef<{ id: string; offset: number } | undefined>();
  const previous = useRef<
    | {
        first: string;
        timestamp: number;
        headIds: Set<string>;
        acknowledgedIds: Set<string>;
      }
    | undefined
  >();
  const [showLatest, setShowLatest] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const pagingIdentity = JSON.stringify([userId, accountId, chat.id, scope.session.generation]);
  const currentLocation = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const pagingRef = useRef({
    identity: pagingIdentity,
    inFlight: false,
    attempted: false,
    scrollTop: 0,
  });
  const touch = useRef<{ startY: number; consumed: boolean } | null>(null);
  if (pagingRef.current.identity !== pagingIdentity) {
    pagingRef.current = {
      identity: pagingIdentity,
      inFlight: false,
      attempted: false,
      scrollTop: 0,
    };
    touch.current = null;
  }
  const paging = pagingRef.current;
  useEffect(() => {
    if (!messages.isError && !messages.isFetching) paging.attempted = false;
  }, [messages.isError, messages.isFetching, messages.dataUpdatedAt, paging]);
  const archivedItems = useMemo(
    () =>
      messages.data?.pages.flatMap((page) =>
        page.items.flatMap((entry) => (entry.kind === 'message' ? [entry.message] : [])),
      ) ?? [],
    [messages.data],
  );
  const calls = useMemo(
    () =>
      messages.data?.pages.flatMap((page) =>
        page.items.flatMap((entry) => (entry.kind === 'call' ? [entry.call] : [])),
      ) ?? [],
    [messages.data],
  );
  const archivedIds = useMemo(
    () => new Set(archivedItems.map((message) => message.id)),
    [archivedItems],
  );
  const acknowledgedKey = useMemo(
    () =>
      whatsappAcknowledgedMessagesQueryKey(userId, scope.session.generation, accountId, chat.id),
    [userId, scope.session.generation, accountId, chat.id],
  );
  useEffect(() => {
    if (archivedIds.size === 0) return;
    scope.queryClient.setQueryData<WhatsAppMessage[]>(acknowledgedKey, (current = []) =>
      current.filter((message) => !archivedIds.has(message.id)),
    );
  }, [acknowledgedKey, acknowledgedMessages.data, archivedIds, scope.queryClient]);
  const items = useMemo(() => {
    const byId = new Map(archivedItems.map((message) => [message.id, message]));
    for (const message of acknowledgedMessages.data) {
      if (!byId.has(message.id)) byId.set(message.id, message);
    }
    return [...byId.values()]
      .filter((message) => deleted.scope !== deletionScope || !deleted.ids.has(message.id))
      .sort((a, b) => {
        const timestampOrder = Date.parse(a.timestamp) - Date.parse(b.timestamp);
        if (timestampOrder !== 0) {
          return timestampOrder;
        }
        if (a.id < b.id) {
          return -1;
        }
        if (a.id > b.id) {
          return 1;
        }
        return 0;
      });
  }, [acknowledgedMessages.data, archivedItems, deleted, deletionScope]);
  const savedFailures = useMemo(
    () => failures.pages.data?.pages.flatMap((page) => page.items) ?? [],
    [failures.pages.data],
  );
  const { rejectedHistory: localRejectedHistory, dismissRejected } = send;
  const seenFailures = useRef<{ identity: string; ids: Set<string> }>({
    identity: pagingIdentity,
    ids: new Set(),
  });
  if (seenFailures.current.identity !== pagingIdentity)
    seenFailures.current = { identity: pagingIdentity, ids: new Set() };
  useEffect(() => {
    if (!failures.pages.isSuccess || failures.pages.isFetching || failures.pages.hasNextPage)
      return;
    const currentIds = new Set(savedFailures.map((failure) => failure.clientRequestId));
    for (const attempt of localRejectedHistory) {
      const id = attempt.input.clientRequestId;
      if (seenFailures.current.ids.has(id) && !currentIds.has(id)) dismissRejected(id);
    }
    for (const id of currentIds) seenFailures.current.ids.add(id);
  }, [
    failures.pages.isSuccess,
    failures.pages.isFetching,
    failures.pages.hasNextPage,
    savedFailures,
    localRejectedHistory,
    dismissRejected,
  ]);
  const rejectedHistory = useMemo(() => {
    const savedIds = new Set(savedFailures.map((failure) => failure.clientRequestId));
    return send.rejectedHistory.filter((attempt) => !savedIds.has(attempt.input.clientRequestId));
  }, [savedFailures, send.rejectedHistory]);
  const timeline = useMemo(() => {
    type Entry =
      | { kind: 'message'; timestamp: string; group: WhatsAppMessage[] }
      | { kind: 'call'; timestamp: string; call: WhatsAppCall }
      | {
          kind: 'rejected';
          timestamp: string;
          attempt: (typeof rejectedHistory)[number];
        }
      | {
          kind: 'savedRejected';
          timestamp: string;
          failure: WhatsAppFailedSend;
        };
    const rejected: Entry[] = [
      ...rejectedHistory.map(
        (attempt): Entry => ({
          kind: 'rejected',
          timestamp: attempt.rejectedAt,
          attempt,
        }),
      ),
      ...savedFailures.map(
        (failure): Entry => ({
          kind: 'savedRejected',
          timestamp: failure.rejectedAt,
          failure,
        }),
      ),
    ].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const entries: Entry[] = [];
    let next = 0;
    const appendRejected = () => {
      entries.push(rejected[next++]);
    };
    const ordered = [
      ...items.map((message) => ({
        kind: 'message' as const,
        timestamp: message.timestamp,
        message,
      })),
      ...calls.map((call) => ({
        kind: 'call' as const,
        timestamp: new Date(call.timestamp * 1000).toISOString(),
        call,
      })),
    ].sort((a, b) => {
      const time = Date.parse(a.timestamp) - Date.parse(b.timestamp);
      if (time) return time;
      if (a.kind === 'message' && b.kind === 'message')
        return a.message.id < b.message.id ? -1 : Number(a.message.id > b.message.id);
      if (a.kind === 'call' && b.kind === 'call')
        return a.call.callId < b.call.callId ? -1 : Number(a.call.callId > b.call.callId);
      return a.kind === 'call' ? -1 : 1;
    });
    let pending: WhatsAppMessage[] = [];
    const flush = () => {
      for (const group of mediaEnabled
        ? groupPhotoMessages(pending)
        : pending.map((item) => [item])) {
        entries.push({ kind: 'message', timestamp: group[0].timestamp, group });
      }
      pending = [];
    };
    for (const item of ordered) {
      const timestamp = item.timestamp;
      while (
        next < rejected.length &&
        Date.parse(rejected[next].timestamp) < Date.parse(timestamp)
      ) {
        flush();
        appendRejected();
      }
      if (item.kind === 'message') pending.push(item.message);
      else {
        flush();
        entries.push(item);
      }
    }
    flush();
    while (next < rejected.length) appendRejected();
    return entries;
  }, [items, calls, mediaEnabled, rejectedHistory, savedFailures]);
  const messageById = useMemo(
    () => new Map(items?.filter((item) => item.chatId === chat.id).map((item) => [item.id, item])),
    [items, chat.id],
  );
  const openQuote = (id: string) => {
    const anchor = messageById.has(id)
      ? document.getElementById(`${listId}-${encodeURIComponent(id)}`)
      : null;
    const target = anchor?.closest('li[data-message-id]') ?? anchor;
    if (target) {
      nearBottom.current = false;
      target.scrollIntoView({ block: 'center' });
      rememberPosition();
      return;
    }
    setSelectedQuote(id);
  };
  const rememberPosition = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    paging.scrollTop = element.scrollTop;
    nearBottom.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 80;
    setShowLatest(!nearBottom.current);
    if (nearBottom.current) setNewMessages(false);
    anchor.current = undefined;
    const top = element.getBoundingClientRect().top;
    for (const row of element.querySelectorAll<HTMLLIElement>('li[data-timeline-id]')) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom <= top) continue;
      anchor.current = {
        id: row.dataset.timelineId!,
        offset: bounds.top - top,
      };
      break;
    }
  }, [paging]);
  const loadEarlier = async () => {
    if (!scope.active || !messages.hasNextPage || messages.isFetching || paging.inFlight) return;
    paging.inFlight = true;
    paging.attempted = true;
    try {
      const result = await messages.fetchNextPage({ cancelRefetch: false });
      if (!result.isError) paging.attempted = false;
    } finally {
      paging.inFlight = false;
    }
  };
  const scrollMessages = () => {
    const element = viewport.current;
    if (!element) return;
    const movingUp = element.scrollTop < paging.scrollTop;
    rememberPosition();
    // Fetch only on upward navigation, never because a capture or resize changed the list.
    if (movingUp && element.scrollTop <= 80 && !messages.isError && !touch.current?.consumed) {
      if (touch.current) touch.current.consumed = true;
      void loadEarlier();
    }
  };
  const jumpToLatest = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    rememberPosition();
  }, [rememberPosition]);
  const failedPositions = useRef<{ identity: string; ids: Set<string> }>({
    identity: pagingIdentity,
    ids: new Set(),
  });
  useLayoutEffect(() => {
    const previous = failedPositions.current;
    const ids = new Set(send.rejectedHistory.map(({ input }) => input.clientRequestId));
    if (previous.identity === pagingIdentity && [...ids].some((id) => !previous.ids.has(id)))
      jumpToLatest();
    failedPositions.current = { identity: pagingIdentity, ids };
  }, [jumpToLatest, pagingIdentity, send.rejectedHistory]);
  const readExpandedText = useCallback(() => {
    // Expansion is an explicit reading action, not newly arriving media.
    // Stop following before the list grows so its observer preserves this position.
    nearBottom.current = false;
    setShowLatest(true);
  }, []);
  useEffect(() => {
    if (!messageList.current || typeof ResizeObserver === 'undefined') return;
    // Media arrives after the initial scroll. Stay at the latest message only
    // while the user is already following the bottom; never interrupt history reading.
    const observer = new ResizeObserver(() => {
      if (nearBottom.current) jumpToLatest();
      else rememberPosition();
    });
    observer.observe(messageList.current);
    return () => observer.disconnect();
  }, [jumpToLatest, rememberPosition]);
  const callOnlyInitialized = useRef<string>();
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || items.length || !calls.length) return;
    if (callOnlyInitialized.current !== pagingIdentity || nearBottom.current) {
      jumpToLatest();
      callOnlyInitialized.current = pagingIdentity;
      return;
    }
    const saved = anchor.current;
    const row =
      saved &&
      Array.from(element.querySelectorAll<HTMLLIElement>('li[data-timeline-id]')).find(
        (candidate) => candidate.dataset.timelineId === saved.id,
      );
    if (row && saved)
      element.scrollTop +=
        row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset;
    rememberPosition();
  }, [items.length, calls, pagingIdentity, jumpToLatest, rememberPosition]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !items?.length) return;
    const earliest = timeline.find((entry) => entry.kind === 'message' || entry.kind === 'call');
    let first = `message:${items[0].id}`;
    if (earliest?.kind === 'call') first = `call:${earliest.call.callId}`;
    else if (earliest?.kind === 'message') first = `message:${earliest.group[0].id}`;
    const last = items[items.length - 1];
    const timestamp = Date.parse(last.timestamp);
    const headIds = new Set<string>();
    for (const entry of messages.data?.pages[0].items ?? []) {
      if (entry.kind === 'message' && Date.parse(entry.message.timestamp) === timestamp)
        headIds.add(entry.message.id);
    }
    const acknowledgedIds = new Set(acknowledgedMessages.data.map((message) => message.id));
    const savedHead = previous.current;
    const addedLatest =
      savedHead !== undefined &&
      timestamp >= savedHead.timestamp &&
      Array.from(headIds).some((id) => !savedHead.headIds.has(id));
    const addedAcknowledgedSend =
      savedHead !== undefined &&
      acknowledgedMessages.data.some(
        (message) =>
          message.fromMe &&
          !archivedIds.has(message.id) &&
          !savedHead.acknowledgedIds.has(message.id),
      );
    if (!savedHead || (addedLatest && nearBottom.current) || addedAcknowledgedSend) {
      jumpToLatest();
    } else {
      if (savedHead.first !== first && anchor.current) {
        const saved = anchor.current;
        const row = Array.from(
          element.querySelectorAll<HTMLLIElement>('li[data-timeline-id]'),
        ).find(
          (candidate) =>
            candidate.dataset.timelineId === saved.id ||
            (saved.id.startsWith('message:') &&
              JSON.parse(candidate.dataset.messageIds ?? '[]').includes(saved.id.slice(8))),
        );
        if (row)
          element.scrollTop +=
            row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset;
      }
      rememberPosition();
      if (addedLatest && !nearBottom.current) setNewMessages(true);
    }
    previous.current = { first, timestamp, headIds, acknowledgedIds };
  }, [
    items,
    timeline,
    messages.data,
    acknowledgedMessages.data,
    archivedIds,
    jumpToLatest,
    rememberPosition,
  ]);
  return (
    <section
      className="flex h-full min-w-0 flex-col"
      aria-label={localize('com_ui_whatsapp_conversation')}
    >
      <header className="border-border-light flex items-center gap-3 border-b px-4 py-2">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          onClick={back}
          aria-label={localize('com_ui_whatsapp_back')}
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Button>
        {isGroup ? (
          <Button
            variant="row-action"
            className="h-auto min-w-0 justify-start text-left whitespace-normal"
            aria-label={localize('com_ui_whatsapp_group_info')}
            onClick={() => setShowGroup(true)}
          >
            {avatar ? (
              <img alt="" src={avatar} className="size-8 shrink-0 rounded-full object-cover" />
            ) : (
              <UsersRound aria-hidden="true" className="text-text-secondary size-6 shrink-0" />
            )}
            <h2 className="min-w-0 text-sm font-semibold break-words">{chat.title || chat.id}</h2>
          </Button>
        ) : (
          <>
            {avatar ? (
              <img alt="" src={avatar} className="size-8 shrink-0 rounded-full object-cover" />
            ) : (
              <UserRound aria-hidden="true" className="text-text-secondary size-6 shrink-0" />
            )}
            <h2 className="min-w-0 text-sm font-semibold break-words">{chat.title || chat.id}</h2>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={localize('com_ui_whatsapp_message_search')}
          ref={searchTrigger}
          onClick={() => setShowSearch(true)}
        >
          <Search aria-hidden="true" className="size-4" />
        </Button>
      </header>
      {avatarEnabled && avatarQuery.error && (
        <Status error={avatarQuery.error} retry={() => void avatarQuery.refetch()} />
      )}
      {showSearch && (
        <MessageSearch
          key={`${userId}:${accountId}:${chat.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          open={showSearch}
          returnFocusRef={searchTrigger}
          onOpenChange={setShowSearch}
          onSelect={(messageId) => {
            setSelectedQuote(messageId);
            setShowSearch(false);
          }}
        />
      )}
      {showGroup && (
        <GroupInfo
          key={`${userId}:${accountId}:${chat.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          open={showGroup}
          onOpenChange={setShowGroup}
        />
      )}
      {selectedQuote && (
        <QuotePreview
          key={`${userId}:${accountId}:${chat.id}:${selectedQuote}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          messageId={selectedQuote}
          close={() => setSelectedQuote(undefined)}
        />
      )}
      {forward && scope.active && (
        <ForwardDialog
          key={`${userId}:${scope.session.generation}:${accountId}:${chat.id}:${forward.id}`}
          userId={userId}
          accountId={accountId}
          source={forward}
          close={() => setForward(undefined)}
        />
      )}
      {shareAttachment && scope.active && mediaEnabled && shareAttachment.media && (
        <ShareWithAgentDialog
          key={`${userId}:${scope.session.generation}:${accountId}:${chat.id}:${shareAttachment.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          message={shareAttachment}
          close={() => setShareAttachment(undefined)}
        />
      )}
      {shareCompletion?.accountId === accountId &&
        shareCompletion.chatId === chat.id &&
        shareCompletion.returnTo === currentLocation && (
          <AgentShareCompletionDialog
            completion={shareCompletion}
            close={() => setShareCompletion(null)}
          />
        )}
      {deleteMessage && scope.active && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !deletion.isLoading) setDeleteMessage(undefined);
          }}
        >
          <DialogContent showCloseButton={false} className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{localize('com_ui_whatsapp_delete_for_everyone')}</DialogTitle>
              <DialogDescription>{localize('com_ui_whatsapp_delete_confirm')}</DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2 p-4">
              <Button
                variant="ghost"
                disabled={deletion.isLoading}
                onClick={() => setDeleteMessage(undefined)}
              >
                {localize('com_ui_cancel')}
              </Button>
              <Button
                disabled={deletion.isLoading}
                onClick={() =>
                  deletion.mutate({
                    message: deleteMessage,
                    identity: deletionScope,
                  })
                }
              >
                {localize('com_ui_delete')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <div
        ref={viewport}
        onScroll={scrollMessages}
        onWheel={(event) => {
          if (event.deltaY < 0 && event.currentTarget.scrollTop <= 0 && !messages.isError)
            void loadEarlier();
        }}
        onTouchStart={(event) => {
          const startY = event.touches[0]?.clientY;
          touch.current = startY == null ? null : { startY, consumed: false };
        }}
        onTouchMove={(event) => {
          const currentY = event.touches[0]?.clientY;
          if (
            touch.current &&
            !touch.current.consumed &&
            currentY != null &&
            currentY - touch.current.startY >= 12 &&
            event.currentTarget.scrollTop <= 0 &&
            !messages.isError
          ) {
            touch.current.consumed = true;
            void loadEarlier();
          }
        }}
        onTouchEnd={() => {
          touch.current = null;
        }}
        onTouchCancel={() => {
          touch.current = null;
        }}
        aria-busy={messages.isFetchingNextPage}
        className="bg-surface-primary-alt min-h-0 flex-1 overflow-y-auto px-3 [overflow-anchor:none] sm:px-5"
      >
        <Status
          loading={messages.isLoading && messages.isFetching}
          error={messages.error}
          purpose={messages.data && !paging.attempted ? 'history-refresh' : 'request'}
          retry={() => {
            if (paging.attempted) void loadEarlier();
            else void messages.refetch();
          }}
        />
        {messages.data?.pages[0]?.callHistoryAvailable === false && (
          <p className="text-text-secondary py-2 text-xs" role="status">
            {localize('com_ui_whatsapp_call_history_unavailable')}
          </p>
        )}
        {messages.data?.pages[0]?.callHistoryAvailable === null && (
          <p className="text-text-secondary py-2 text-xs" role="status">
            {localize('com_ui_whatsapp_call_history_pending')}
          </p>
        )}
        {messages.hasNextPage && (
          <Button
            variant="outline"
            className="my-3"
            disabled={messages.isFetching}
            onClick={() => void loadEarlier()}
          >
            {messages.isFetchingNextPage ? (
              <span role="status">{localize('com_ui_loading')}</span>
            ) : (
              localize('com_ui_whatsapp_more_messages')
            )}
          </Button>
        )}
        {timeline.length === 0 &&
          messages.isSuccess &&
          !messages.isFetching &&
          failures.pages.isSuccess &&
          !failures.pages.isFetching &&
          !failures.pages.hasNextPage && (
            <p role="status" className="text-text-secondary py-4 text-sm">
              {localize('com_ui_whatsapp_no_messages')}
            </p>
          )}
        <ol ref={messageList} className="space-y-1 py-3">
          {timeline.map((entry, index) => {
            const date = new Date(entry.timestamp);
            const previous = index > 0 ? new Date(timeline[index - 1].timestamp) : undefined;
            const startsDay = !previous || date.toDateString() !== previous.toDateString();
            if (entry.kind === 'rejected' || entry.kind === 'savedRejected') {
              return (
                <li
                  key={`rejected:${entry.kind === 'rejected' ? entry.attempt.input.clientRequestId : entry.failure.clientRequestId}`}
                >
                  {startsDay && (
                    <div className="flex justify-center py-2">
                      <time
                        dateTime={entry.timestamp}
                        className="bg-surface-primary text-text-secondary rounded-theme-control px-3 py-1 text-xs shadow-sm"
                      >
                        {date.toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </time>
                    </div>
                  )}
                  <div className="flex justify-end">
                    {entry.kind === 'rejected' ? (
                      <RejectedMessage
                        attempt={entry.attempt}
                        send={send}
                        ready={
                          scope.active &&
                          !failures.pages.isLoading &&
                          !failures.pages.isError &&
                          !failures.pages.isFetching
                        }
                        allowDismiss={
                          !failures.pages.isLoading &&
                          !failures.pages.isError &&
                          !failures.pages.isFetching
                        }
                        onRefused={() =>
                          showToast({
                            message: localize('com_ui_whatsapp_send_error'),
                            status: 'error',
                          })
                        }
                      />
                    ) : (
                      <SavedRejectedMessage
                        failure={entry.failure}
                        userId={userId}
                        accountId={accountId}
                        send={send}
                        dismiss={async (id) => {
                          await failures.dismiss.mutateAsync(id);
                          send.dismissRejected(id);
                        }}
                      />
                    )}
                  </div>
                </li>
              );
            }
            if (entry.kind === 'call') {
              let label = localize('com_ui_whatsapp_call');
              if (entry.call.media === 'video') label = localize('com_ui_whatsapp_call_video');
              else if (entry.call.media === 'audio') label = localize('com_ui_whatsapp_call_voice');
              if (entry.call.outcome === 'missed') label = localize('com_ui_whatsapp_call_missed');
              else if (entry.call.outcome === 'rejected')
                label = localize('com_ui_whatsapp_call_rejected');
              return (
                <li
                  key={`call:${entry.call.callId}`}
                  data-timeline-id={`call:${entry.call.callId}`}
                >
                  {startsDay && (
                    <div className="flex justify-center py-2">
                      <time
                        dateTime={entry.timestamp}
                        className="bg-surface-primary text-text-secondary rounded-theme-control px-3 py-1 text-xs shadow-sm"
                      >
                        {date.toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </time>
                    </div>
                  )}
                  <div className="bg-surface-primary rounded-theme-surface text-text-primary flex w-fit items-center gap-2 px-3 py-2 text-sm shadow-sm">
                    <Phone aria-hidden="true" className="size-4" />
                    <span>
                      {label}
                      {entry.call.durationSeconds !== undefined
                        ? ` · ${entry.call.durationSeconds}s`
                        : ''}
                    </span>
                    <time className="text-text-secondary text-xs" dateTime={entry.timestamp}>
                      {date.toLocaleTimeString('en', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                  </div>
                </li>
              );
            }
            const group = entry.group;
            const message = group[0];
            return (
              <li
                key={message.id}
                id={`${listId}-${encodeURIComponent(message.id)}`}
                data-message-id={message.id}
                data-timeline-id={`message:${message.id}`}
                data-message-last-id={group[group.length - 1].id}
                data-message-ids={JSON.stringify(group.map((item) => item.id))}
              >
                {group.slice(1).map((item) => (
                  <span
                    key={item.id}
                    id={`${listId}-${encodeURIComponent(item.id)}`}
                    aria-hidden="true"
                  />
                ))}
                {startsDay && (
                  <div className="flex justify-center py-2">
                    <time
                      dateTime={message.timestamp}
                      className="bg-surface-primary text-text-secondary rounded-theme-control px-3 py-1 text-xs shadow-sm"
                    >
                      {date.toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </time>
                  </div>
                )}
                <ResolvedMessage
                  userId={userId}
                  accountId={accountId}
                  message={message}
                  mediaOwner={
                    mediaEnabled ? { userId, accountId, transcriptionEnabled } : undefined
                  }
                  album={group.length > 1 ? group : undefined}
                  quotedMessage={
                    message.replyTo ? messageById.get(message.replyTo.messageId) : undefined
                  }
                  onQuote={openQuote}
                  onExpand={readExpandedText}
                  onReply={scope.active ? setReply : undefined}
                  onForward={scope.active ? setForward : undefined}
                  onShareAttachment={scope.active && mediaEnabled ? setShareAttachment : undefined}
                  onDelete={scope.active && deleteEnabled ? setDeleteMessage : undefined}
                />
              </li>
            );
          })}
        </ol>
      </div>
      <footer className="bg-surface-secondary relative px-3 py-3 sm:px-5">
        {showLatest && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex -translate-y-full justify-center pb-2">
            <Button
              variant="floating"
              size="icon-sm"
              className="pointer-events-auto"
              onClick={jumpToLatest}
              aria-label={localize(
                newMessages ? 'com_ui_whatsapp_new_messages' : 'com_ui_scroll_to_bottom',
              )}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </Button>
          </div>
        )}
        {scope.active && (
          <ReadPosition
            key={`read:${userId}:${scope.session.generation}:${accountId}:${chat.id}`}
            userId={userId}
            accountId={accountId}
            chatId={chat.id}
            viewport={viewport}
            messages={messageById}
            archivedMessageIds={archivedIds}
          />
        )}
        <ComposerBody
          key={`composer:${userId}:${scope.session.generation}:${accountId}:${chat.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          reply={reply}
          cancelReply={() => setReply(undefined)}
          send={send}
          showRejected={false}
        />
        {showSettings && (
          <SettingsDialog
            open={showSettings}
            onOpenChange={setShowSettings}
            initialTab="connections"
          />
        )}
      </footer>
    </section>
  );
}
