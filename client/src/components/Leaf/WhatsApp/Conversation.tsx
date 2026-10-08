import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, Send } from 'lucide-react';
import { Button, Label, Textarea } from '@librechat/client';
import type { WhatsAppChat, WhatsAppMessage } from 'librechat-data-provider';
import { useWhatsAppMessages } from '~/data-provider/Leaf/whatsapp';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { SettingsDialog } from '~/components/Nav/Settings/index';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';
import Text from './Text';
import Media from './Media';
import PhotoAlbum from './PhotoAlbum';
import { groupPhotoMessages } from './photoGroups';

export function Composer({
  userId,
  accountId,
  chatId,
  openSettings,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  openSettings: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const features = useWhatsAppFeatures(userId);
  const connection = useWhatsAppConnection(userId, accountId, features.data?.connections === true);
  const send = useWhatsAppSend(userId, accountId, chatId);
  const unlinked = connection.data?.verifiedConnected === false;
  const unavailable = features.data?.manualSend !== true;
  const knownUnavailable = features.data?.manualSend === false;
  const pending =
    send.isLoading ||
    features.isLoading ||
    (features.data?.connections === true && connection.isLoading);
  useEffect(() => {
    if (send.data?.status === 'sent')
      setText((current) => (current === send.acknowledgedText ? '' : current));
  }, [send.data, send.acknowledgedText]);
  useEffect(() => {
    setText('');
  }, [userId, accountId, chatId, send.active]);
  useEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${input.current.scrollHeight}px`;
  }, [text]);
  const inactive =
    unlinked ||
    send.errorCode === 'WHATSAPP_SEND_NOT_CONNECTED' ||
    send.errorCode === 'WHATSAPP_CONNECTION_NOT_READY';
  const queryError = features.error || connection.error;
  const diagnostic = send.errorCode || queryError?.message || send.archiveError?.message;
  const canSendNew = !pending && !queryError && !inactive && !unavailable && send.canSendNew(text);
  let feedback = '';
  let alert = false;
  let action: (() => void) | undefined;
  let actionLabel = '';
  if (!send.active) {
    feedback = localize('com_ui_leaf_session_locked');
    alert = true;
  } else if (send.isLoading) {
    feedback = localize('com_ui_whatsapp_send_pending');
  } else if (send.unresolved) {
    feedback = localize('com_ui_whatsapp_send_uncertain_compact');
    alert = true;
    action = send.recover;
    actionLabel = localize('com_ui_whatsapp_send_check');
  } else if (send.data?.status === 'sent') {
    feedback = localize('com_ui_whatsapp_send_ack');
    if (send.archiveError) feedback = localize('com_ui_whatsapp_send_capture_failed');
    if (send.data.providerHistory === 'failed')
      feedback = localize('com_ui_whatsapp_send_history_failed');
    alert = send.data.providerHistory === 'failed' || !!send.archiveError;
  } else if (send.data?.status === 'rejected') {
    feedback = localize('com_ui_whatsapp_send_rejected');
    alert = true;
  } else if (queryError) {
    feedback = localize('com_ui_whatsapp_send_service_unavailable');
    alert = true;
    action = () => {
      void (features.error ? features.refetch() : connection.refetch());
    };
    actionLabel = localize('com_ui_retry');
  } else if (inactive || knownUnavailable) {
    feedback = localize(
      inactive ? 'com_ui_whatsapp_send_connection_required' : 'com_ui_whatsapp_send_unavailable',
    );
    action = openSettings;
    actionLabel = localize('com_ui_whatsapp_open_connections');
  } else if (send.error) {
    feedback = localize('com_ui_whatsapp_send_error');
    alert = true;
  } else if (pending) {
    feedback = localize('com_ui_loading');
  }
  return (
    <form
      className="space-y-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (send.active && !pending && !unlinked && !unavailable && !send.unresolved)
          send.send(text);
      }}
    >
      <Label htmlFor={`${id}-message`} className="sr-only">
        {localize('com_ui_whatsapp_message')}
      </Label>
      <div className="flex items-end gap-2 rounded-theme-surface border border-border-medium bg-surface-primary p-1">
        <Textarea
          id={`${id}-message`}
          ref={input}
          rows={1}
          className="max-h-32 min-h-10 min-w-0 flex-1 overflow-y-auto py-2"
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={!send.active || pending || unlinked || unavailable}
          placeholder={localize('com_ui_whatsapp_message_placeholder')}
        />
        <Button
          type="submit"
          size="icon"
          aria-label={localize('com_ui_whatsapp_send')}
          disabled={
            !send.active || pending || unlinked || unavailable || send.unresolved || !text.trim()
          }
        >
          <Send aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {feedback && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs leading-4 text-text-secondary">
          <p role={alert ? 'alert' : 'status'} className="min-w-0 [overflow-wrap:anywhere]">
            {feedback}
          </p>
          {action && (
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={action}>
              {actionLabel}
            </Button>
          )}
          {canSendNew && (
            <Button variant="outline" size="sm" onClick={() => send.sendNew(text)}>
              {localize('com_ui_whatsapp_send_new')}
            </Button>
          )}
          {diagnostic && (
            <details className="min-w-0">
              <summary className="cursor-pointer">
                {localize('com_ui_whatsapp_error_details')}
              </summary>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{diagnostic}</p>
            </details>
          )}
        </div>
      )}
      {(canSendNew || send.uncertainHistory.length > 0) && (
        <p role="alert" className="text-xs leading-4 text-text-secondary">
          {localize('com_ui_whatsapp_send_previous_uncertain')}
        </p>
      )}
    </form>
  );
}

export function Message({
  message,
  mediaOwner,
  album,
}: {
  message: WhatsAppMessage;
  mediaOwner?: { userId: string; accountId: string };
  album?: WhatsAppMessage[];
}) {
  const localize = useLocalize();
  const timestamp = new Date(message.timestamp);
  const showSender = !message.fromMe && message.chatId.endsWith('@g.us');
  const retrievable =
    mediaOwner &&
    message.media &&
    ['image', 'audio', 'video', 'gif', 'sticker', 'document'].includes(message.media.type);
  const albumView =
    album && album.length > 1 && mediaOwner ? (
      <PhotoAlbum messages={album} {...mediaOwner} />
    ) : null;
  return (
    <article
      aria-label={localize(
        message.fromMe ? 'com_ui_whatsapp_outgoing' : 'com_ui_whatsapp_incoming',
      )}
      className={`w-fit min-w-0 max-w-[90%] space-y-1 rounded-theme-surface px-3 py-2 text-sm leading-5 shadow-sm sm:max-w-[75%] ${message.fromMe ? 'ml-auto rounded-br-theme-control bg-accent-primary/15' : 'mr-auto rounded-bl-theme-control bg-surface-primary'}`}
    >
      {showSender && message.senderId !== undefined && (
        <header className="break-all text-xs font-semibold text-text-secondary">
          {message.senderId}
        </header>
      )}
      {message.text !== undefined && <Text text={message.text} />}
      {message.media && (
        <div className="space-y-1 text-sm text-text-secondary">
          {!retrievable && (
            <p>{localize('com_ui_whatsapp_attachment', { type: message.media.type })}</p>
          )}
          {message.media.caption !== undefined && message.media.caption !== message.text && (
            <Text text={message.media.caption} />
          )}
          {retrievable && mediaOwner ? (
            albumView || (
              <Media
                {...mediaOwner}
                chatId={message.chatId}
                messageId={message.id}
                mediaType={message.media.type}
                document={message.media.type === 'document' ? message.media : undefined}
              />
            )
          ) : (
            <p>{localize('com_ui_whatsapp_attachment_unavailable')}</p>
          )}
          {!(retrievable && message.media.type === 'document') &&
            (message.media.filename !== undefined || message.media.mimeType !== undefined) && (
              <details className="text-xs">
                <summary className="cursor-pointer">
                  {localize('com_ui_whatsapp_attachment_details')}
                </summary>
                {message.media.filename !== undefined && (
                  <p className="break-all">{message.media.filename}</p>
                )}
                {message.media.mimeType !== undefined && <p>{message.media.mimeType}</p>}
              </details>
            )}
        </div>
      )}
      {message.text === undefined && message.media === undefined && (
        <p className="text-sm text-text-secondary">{localize('com_ui_whatsapp_no_content')}</p>
      )}
      <time
        dateTime={message.timestamp}
        title={timestamp.toLocaleString('en')}
        className="block text-right text-xs leading-4 text-text-secondary"
      >
        {timestamp.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}
      </time>
    </article>
  );
}

export default function Conversation({
  userId,
  accountId,
  chat,
  back,
  live = false,
  mediaEnabled = false,
}: {
  userId: string;
  accountId: string;
  chat: WhatsAppChat;
  back: () => void;
  live?: boolean;
  mediaEnabled?: boolean;
}) {
  const localize = useLocalize();
  const messages = useWhatsAppMessages(userId, accountId, chat.id, live);
  const [showSettings, setShowSettings] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLOListElement>(null);
  const nearBottom = useRef(true);
  const anchor = useRef<{ id: string; offset: number } | undefined>();
  const previous = useRef<{ first: string; timestamp: number; headIds: Set<string> } | undefined>();
  const [showLatest, setShowLatest] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const items = useMemo(
    () =>
      messages.data?.pages
        .flatMap((page) => page.items)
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
        }),
    [messages.data],
  );
  const groups = useMemo(
    () => (mediaEnabled ? groupPhotoMessages(items ?? []) : (items?.map((item) => [item]) ?? [])),
    [items, mediaEnabled],
  );
  const rememberPosition = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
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
  }, []);
  const jumpToLatest = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    rememberPosition();
  }, [rememberPosition]);
  useEffect(() => {
    if (!messageList.current || typeof ResizeObserver === 'undefined') return;
    // Media arrives after the initial scroll. Stay at the latest message only
    // while the user is already following the bottom; never interrupt history reading.
    const observer = new ResizeObserver(() => {
      if (nearBottom.current) jumpToLatest();
    });
    observer.observe(messageList.current);
    return () => observer.disconnect();
  }, [jumpToLatest]);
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
      <header className="flex items-center gap-3 border-b border-border-light px-4 py-2">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          onClick={back}
          aria-label={localize('com_ui_whatsapp_back')}
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Button>
        <h2 className="min-w-0 break-words text-sm font-semibold">{chat.title || chat.id}</h2>
      </header>
      <div
        ref={viewport}
        onScroll={rememberPosition}
        style={{ overflowAnchor: 'none' }}
        className="min-h-0 flex-1 overflow-y-auto bg-surface-primary-alt px-3 sm:px-5"
      >
        <Status
          loading={messages.isLoading && messages.isFetching}
          error={messages.error}
          retry={() => void messages.refetch()}
        />
        {messages.hasNextPage && (
          <Button
            variant="outline"
            className="my-3"
            disabled={messages.isFetching}
            onClick={() => void messages.fetchNextPage()}
          >
            {localize('com_ui_whatsapp_more_messages')}
          </Button>
        )}
        {items?.length === 0 && !messages.isError && (
          <p role="status" className="py-4 text-sm text-text-secondary">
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
                data-message-id={message.id}
                data-message-ids={JSON.stringify(group.map((item) => item.id))}
              >
                {startsDay && (
                  <div className="flex justify-center py-2">
                    <time
                      dateTime={message.timestamp}
                      className="rounded-theme-control bg-surface-primary px-3 py-1 text-xs text-text-secondary shadow-sm"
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
                  mediaOwner={mediaEnabled ? { userId, accountId } : undefined}
                  album={group.length > 1 ? group : undefined}
                />
              </li>
            );
          })}
        </ol>
      </div>
      {showLatest && (
        <div className="flex justify-center bg-surface-secondary">
          <Button variant="outline" size="sm" onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" className="mr-1 size-4" />
            {localize(newMessages ? 'com_ui_whatsapp_new_messages' : 'com_ui_scroll_to_bottom')}
          </Button>
        </div>
      )}
      <footer className="bg-surface-secondary px-3 py-3 sm:px-5">
        <Composer
          key={`${userId}:${accountId}:${chat.id}`}
          userId={userId}
          accountId={accountId}
          chatId={chat.id}
          openSettings={() => setShowSettings(true)}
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
