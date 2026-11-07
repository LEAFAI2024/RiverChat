import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import {
  ArrowDown,
  ArrowLeft,
  Forward,
  Ellipsis,
  Reply,
  Search,
  Send,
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
import type { WhatsAppChat } from 'librechat-data-provider';
import type { WhatsAppUploadResult } from '../../../../../packages/data-provider/src/whatsappSend';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import {
  useWhatsAppAcknowledgedMessages,
  useWhatsAppMessages,
  whatsappAcknowledgedMessagesQueryKey,
} from '~/data-provider/Leaf/whatsapp';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
  useWhatsAppOwnerScope,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  editMentionText,
  emptyMentionDraft,
  hasVisibleMention,
  selectMentionMembers,
} from './composerMentions';
import { useWhatsAppGroupInfo, useWhatsAppQuotedMessage } from '~/data-provider/Leaf/whatsappGroup';
import { FilePicker, FileStrip, MemberSelector, ReplyStrip } from './ComposerControls';
import { useWhatsAppUpload } from '~/data-provider/Leaf/whatsappUpload';
import { useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { getWhatsAppConnectionDisplay } from './connectionStatus';
import SettingsDialog from '~/components/Nav/Settings/Dialog';
import { isWhatsAppSessionInvalid } from './errors';
import { groupPhotoMessages } from './photoGroups';
import useLocalize from '~/hooks/useLocalize';
import Text, { hasSourceURL } from './Text';
import MessageSearch from './MessageSearch';
import ReadPosition from './ReadPosition';
import ForwardDialog from './Forward';
import PhotoAlbum from './PhotoAlbum';
import GroupInfo from './GroupInfo';
import Status from './Status';
import Record from './Record';
import Media from './Media';

export function Composer({
  userId,
  accountId,
  chatId,
  reply,
  cancelReply,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  openSettings?: () => void;
  reply?: WhatsAppMessage;
  cancelReply?: () => void;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const id = useId();
  const [draft, setDraft] = useState(emptyMentionDraft);
  const { text, mentions } = draft;
  const [file, setFile] = useState<File>();
  const [voice, setVoice] = useState(false);
  const [staged, setStaged] = useState<{ file: File; result: WhatsAppUploadResult }>();
  const [uploadError, setUploadError] = useState<Error>();
  const input = useRef<HTMLTextAreaElement>(null);
  const lastNotice = useRef('');
  const features = useWhatsAppFeatures(userId);
  const connection = useWhatsAppConnection(userId, accountId, features.data?.connections === true);
  const send = useWhatsAppSend(userId, accountId, chatId);
  const upload = useWhatsAppUpload(userId, accountId, chatId);
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const group = useWhatsAppGroupInfo(userId, accountId, chatId, mentions.length > 0);
  const operationIdentity = JSON.stringify([userId, accountId, chatId, scope.session.generation]);
  const operation = useMemo(
    () => ({ identity: operationIdentity, retired: false, version: 0, busy: false }),
    [operationIdentity],
  );
  const replyTo = useMemo(
    () =>
      reply && reply.chatId === chatId && reply.id.trim()
        ? { messageId: reply.id, ...(reply.senderId ? { senderId: reply.senderId } : {}) }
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
  const connectionReady =
    features.data?.connections !== true ||
    (connection.data?.verifiedConnected === true && connection.data.desiredRunning === true);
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
  const queryError = features.error || connection.error;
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
    connectionReady &&
    !pending &&
    !queryError &&
    !unavailable &&
    !invalidReply &&
    !invalidVoice &&
    !unsupportedMentions &&
    !invalidMentions;
  const canSendNew =
    ready &&
    (!file || staged?.file === file) &&
    send.canSendNew(text, options, file && staged?.file === file ? staged.result : undefined);
  const hasComposerContent = !!text.trim() || !!file;
  const selectFile = (selected: File) => {
    if (!ready || file || operation.busy) return;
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
  };
  const submit = async (kind: 'send' | 'new' | 'upload') => {
    if (
      !ready ||
      operation.retired ||
      operation.busy ||
      (kind === 'send' && send.unresolved) ||
      (kind === 'new' && !canSendNew) ||
      (!text.trim() && !file)
    )
      return;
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
        attachment = { uploadId: result.uploadId, ...(voice ? { voice: true as const } : {}) };
        uploadReceipt = result;
      }
      if (operation.retired || operation.version !== version) return;
      scope.check();
      setUploadError(undefined);
      if (kind === 'upload') return;
      const content = { ...options, ...(attachment ? { attachment } : {}) };
      if (kind === 'new') send.sendNew(text, content, uploadReceipt);
      else send.send(text, content, uploadReceipt);
    } catch (error) {
      if (!operation.retired && operation.version === version)
        setUploadError(error instanceof Error ? error : new Error('WHATSAPP_UPLOAD_FAILED'));
    } finally {
      if (operation.version === version) operation.busy = false;
    }
  };
  let feedback = '';
  let alert = false;
  let action: (() => void) | undefined;
  let actionLabel = '';
  if (send.errorCode === 'SESSION_INVALID') {
    feedback = localize(
      send.unresolved
        ? 'com_ui_whatsapp_send_uncertain_session'
        : 'com_ui_whatsapp_session_required',
    );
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
  } else if (invalidMentions) {
    feedback = localize('com_ui_whatsapp_mentions_unavailable');
    alert = true;
  } else if (unsupportedMentions) {
    feedback = localize('com_ui_whatsapp_attachment_mentions_unsupported');
    alert = true;
  } else if (send.isLoading) {
    feedback = localize('com_ui_whatsapp_send_pending');
  } else if (send.errorCode === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN') {
    feedback = localize('com_ui_whatsapp_send_duplicate_uncertain');
    alert = true;
    if (send.unresolvedRequestId) {
      action = send.recover;
      actionLabel = localize('com_ui_whatsapp_send_check');
    }
  } else if (send.unresolved && send.data?.status !== 'sent') {
    feedback = localize('com_ui_whatsapp_send_uncertain_compact');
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
  } else if (send.error) {
    feedback = localize('com_ui_whatsapp_send_error');
    alert = true;
  } else if (pending) {
    feedback = localize('com_ui_loading');
  }
  if (send.unresolved) {
    action = send.recover;
    actionLabel = localize('com_ui_whatsapp_send_check');
  }
  const shouldNotify =
    !!feedback && !pending && (!!alert || disconnected || knownUnavailable || send.unresolved);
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
        void submit('send');
      }}
    >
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
              aria-label={localize('com_ui_whatsapp_mention_remove', { member: memberId })}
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
        <FilePicker select={selectFile} disabled={!ready || !!file} />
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
            disabled={
              !send.active ||
              pending ||
              !!queryError ||
              !connectionReady ||
              unavailable ||
              send.unresolved ||
              invalidReply ||
              invalidVoice ||
              unsupportedMentions ||
              invalidMentions
            }
          >
            <Send aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <Record
            ownerKey={operationIdentity}
            disabled={
              !ready || !!file || !!text.trim() || !!reply || mentions.length > 0 || send.unresolved
            }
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
      {!pending && (action || canSendNew || (send.unresolved && file && staged?.file !== file)) && (
        <div className="border-border-medium bg-surface-primary absolute right-2 bottom-full z-10 mb-2 flex max-w-full flex-wrap items-center gap-2 rounded-lg border p-2 shadow-md">
          {action && (
            <Button
              variant="text-action"
              size="bare"
              disabled={!send.active || send.archiveRetrying}
              onClick={action}
            >
              {actionLabel}
            </Button>
          )}
          {canSendNew && (
            <Button variant="text-action" size="bare" onClick={() => void submit('new')}>
              {localize('com_ui_whatsapp_send_new')}
            </Button>
          )}
          {send.unresolved && file && staged?.file !== file && (
            <Button
              variant="text-action"
              size="bare"
              disabled={!ready}
              onClick={() => void submit('upload')}
            >
              {localize('com_ui_whatsapp_upload_confirm')}
            </Button>
          )}
        </div>
      )}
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
  onExpand,
}: {
  message: WhatsAppMessage;
  mediaOwner?: { userId: string; accountId: string; transcriptionEnabled?: boolean };
  album?: WhatsAppMessage[];
  quotedMessage?: WhatsAppMessage;
  onQuote?: (messageId: string) => void;
  onReply?: (message: WhatsAppMessage) => void;
  onForward?: (message: WhatsAppMessage) => void;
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
  const bodyText =
    quotePrefix !== undefined && message.text?.startsWith(quotePrefix)
      ? message.text.slice(quotePrefix.length)
      : message.text;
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
        {timestamp.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}
      </time>
    </div>
  );
  const actions = (onReply || onForward) && (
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
          <div className="border-border-medium w-full border-l-2 px-2 py-1">
            <span className="text-text-secondary text-xs break-all">
              {quotedMessage?.senderName ||
                (quotedMessage?.senderId !== message.chatId
                  ? quotedMessage?.senderId
                  : undefined) ||
                message.replyTo.messageId}
            </span>
            <span className="line-clamp-2 text-xs break-words">
              {quotedMessage?.text ?? localize('com_ui_whatsapp_quote_open')}
            </span>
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
            <p>{localize('com_ui_whatsapp_attachment', { type: message.media.type })}</p>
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
          {quote.data && <Message message={quote.data} mediaOwner={{ userId, accountId }} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function Conversation({
  userId,
  accountId,
  chat,
  back,
  live = false,
  mediaEnabled = false,
  transcriptionEnabled = false,
}: {
  userId: string;
  accountId: string;
  chat: WhatsAppChat;
  back: () => void;
  live?: boolean;
  mediaEnabled?: boolean;
  transcriptionEnabled?: boolean;
}) {
  const localize = useLocalize();
  const messages = useWhatsAppMessages(userId, accountId, chat.id, live);
  const acknowledgedMessages = useWhatsAppAcknowledgedMessages(userId, accountId, chat.id);
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const [showSettings, setShowSettings] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const [reply, setReply] = useState<WhatsAppMessage>();
  const [forward, setForward] = useState<WhatsAppMessage>();
  const [selectedQuote, setSelectedQuote] = useState<string>();
  const listId = useId();
  const isGroup = chat.id.endsWith('@g.us');
  useEffect(() => {
    setReply(undefined);
    setForward(undefined);
    setSelectedQuote(undefined);
    setShowSearch(false);
  }, [userId, accountId, chat.id, scope.active, scope.session.generation]);
  const viewport = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLOListElement>(null);
  const nearBottom = useRef(true);
  const anchor = useRef<{ id: string; offset: number } | undefined>();
  const previous = useRef<{ first: string; timestamp: number; headIds: Set<string> } | undefined>();
  const [showLatest, setShowLatest] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const pagingIdentity = JSON.stringify([userId, accountId, chat.id, scope.session.generation]);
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
    () => messages.data?.pages.flatMap((page) => page.items) ?? [],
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
    return [...byId.values()].sort((a, b) => {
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
  }, [acknowledgedMessages.data, archivedItems]);
  const groups = useMemo<WhatsAppMessage[][]>(
    () => (mediaEnabled ? groupPhotoMessages(items ?? []) : (items?.map((item) => [item]) ?? [])),
    [items, mediaEnabled],
  );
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
    for (const row of element.querySelectorAll<HTMLLIElement>('li[data-message-id]')) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom <= top) continue;
      anchor.current = { id: row.dataset.messageId!, offset: bounds.top - top };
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
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !items?.length) return;
    const first = items[0].id;
    const last = items[items.length - 1];
    const timestamp = Date.parse(last.timestamp);
    const headIds = new Set<string>();
    for (const message of messages.data?.pages[0].items ?? []) {
      if (Date.parse(message.timestamp) === timestamp) headIds.add(message.id);
    }
    const savedHead = previous.current;
    const addedLatest =
      savedHead !== undefined &&
      timestamp >= savedHead.timestamp &&
      Array.from(headIds).some((id) => !savedHead.headIds.has(id));
    if (!previous.current || (addedLatest && nearBottom.current)) {
      jumpToLatest();
    } else {
      if (previous.current.first !== first && anchor.current) {
        const saved = anchor.current;
        const row = Array.from(element.querySelectorAll<HTMLLIElement>('li[data-message-id]')).find(
          (candidate) =>
            candidate.dataset.messageId === saved.id ||
            JSON.parse(candidate.dataset.messageIds ?? '[]').includes(saved.id),
        );
        if (row)
          element.scrollTop +=
            row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset;
      }
      rememberPosition();
      if (addedLatest && !nearBottom.current) setNewMessages(true);
    }
    previous.current = { first, timestamp, headIds };
  }, [items, messages.data, jumpToLatest, rememberPosition]);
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
            <UsersRound aria-hidden="true" className="text-text-secondary size-6 shrink-0" />
            <h2 className="min-w-0 text-sm font-semibold break-words">{chat.title || chat.id}</h2>
          </Button>
        ) : (
          <>
            <UserRound aria-hidden="true" className="text-text-secondary size-6 shrink-0" />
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
        {items.length === 0 && messages.isSuccess && !messages.isFetching && (
          <p role="status" className="text-text-secondary py-4 text-sm">
            {localize('com_ui_whatsapp_no_messages')}
          </p>
        )}
        <ol ref={messageList} className="space-y-1 py-3">
          {groups.map((group, index) => {
            const message = group[0];
            const date = new Date(message.timestamp);
            const previousGroup = groups[index - 1];
            const previous = previousGroup
              ? new Date(previousGroup[previousGroup.length - 1].timestamp)
              : undefined;
            const startsDay = !previous || date.toDateString() !== previous.toDateString();
            return (
              <li
                key={message.id}
                id={`${listId}-${encodeURIComponent(message.id)}`}
                data-message-id={message.id}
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
                <Message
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
        <Composer
          key={`composer:${userId}:${scope.session.generation}:${accountId}:${chat.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          reply={reply}
          cancelReply={() => setReply(undefined)}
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
