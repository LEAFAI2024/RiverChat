import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageType, SessionType } from '@openim/wasm-client-sdk';
import { dataService, DynamicQueryKeys, MutationKeys } from 'librechat-data-provider';
import type { MessageItem } from '@openim/wasm-client-sdk/lib/types/entity';
import type { SocialRoomConnection, SocialRoomConnectionState } from './openim';
import { acquireSocialRoomConnection } from './openim';
import { useAuthContext, useLocalize } from '~/hooks';

const PAGE_SIZE = 30;

function mergeMessages(current: MessageItem[], incoming: MessageItem[]): MessageItem[] {
  const messages = new Map(current.map((message) => [message.clientMsgID, message]));
  incoming.forEach((message) => messages.set(message.clientMsgID, message));
  return [...messages.values()].sort(
    (left, right) =>
      left.sendTime - right.sendTime || left.clientMsgID.localeCompare(right.clientMsgID),
  );
}

function getMessageText(message: MessageItem, unsupported: string): string {
  if (message.contentType === MessageType.TextMessage) return message.textElem?.content ?? '';
  if (message.contentType === MessageType.AtTextMessage) return message.atTextElem?.text ?? '';
  return unsupported;
}

export default function RoomChat({
  roomId,
  openIMGroupId,
}: {
  roomId: string;
  openIMGroupId: string;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const userId = user?.id ?? '';
  const [connection, setConnection] = useState<SocialRoomConnection>();
  const [connectionState, setConnectionState] = useState<SocialRoomConnectionState>('connecting');
  const [connectionError, setConnectionError] = useState(false);
  const [connectionRequiresReload, setConnectionRequiresReload] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const [draft, setDraft] = useState('');

  const sessionQuery = useQuery(
    DynamicQueryKeys.socialIMSession(userId),
    () => dataService.getSocialIMSession(),
    {
      enabled: !!userId,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );

  const receiveMessages = useCallback(
    (received: MessageItem[]) => {
      const matching = received.filter(
        (message) => message.sessionType === SessionType.Group && message.groupID === openIMGroupId,
      );
      if (matching.length) setMessages((current) => mergeMessages(current, matching));
    },
    [openIMGroupId],
  );

  useEffect(() => {
    const session = sessionQuery.data;
    if (!session || !userId || !openIMGroupId) return;
    if (session.principalId !== userId) {
      setConnectionError(true);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    let ownedConnection: SocialRoomConnection | undefined;
    let unsubscribeConnectionState: () => void = () => {};
    setConnection(undefined);
    setConnectionState('connecting');
    setConnectionError(false);
    setConnectionRequiresReload(false);
    setMessages([]);
    setHasMore(false);
    void acquireSocialRoomConnection(session, openIMGroupId, receiveMessages, {
      signal: controller.signal,
    })
      .then((nextConnection) => {
        ownedConnection = nextConnection;
        if (cancelled) {
          return nextConnection.release();
        }
        setConnectionState(nextConnection.getConnectionState());
        unsubscribeConnectionState = nextConnection.subscribeConnectionState((state) => {
          if (!cancelled) setConnectionState(state);
        });
        setConnection(nextConnection);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setConnectionState('disconnected');
        setConnectionError(true);
        setConnectionRequiresReload(
          error instanceof Error &&
            ['SOCIAL_IM_RELOAD_REQUIRED', 'SOCIAL_IM_LOGIN_PENDING'].includes(error.message),
        );
      });
    return () => {
      cancelled = true;
      controller.abort();
      unsubscribeConnectionState();
      if (ownedConnection) void ownedConnection.release().catch(() => undefined);
    };
  }, [connectionAttempt, openIMGroupId, receiveMessages, sessionQuery.data, userId]);

  const historyQuery = useQuery(
    DynamicQueryKeys.socialRoomHistory(userId, roomId, openIMGroupId),
    async () => {
      if (!connection) throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
      const response = await connection.getHistory('', PAGE_SIZE);
      if (response.errCode !== 0 || !response.data || response.data.errCode !== 0)
        throw new Error('SOCIAL_IM_HISTORY_UNAVAILABLE');
      return response.data;
    },
    {
      enabled: !!connection,
      retry: false,
      cacheTime: 0,
    },
  );

  useEffect(() => {
    const result = historyQuery.data;
    if (!result) return;
    setMessages((current) => mergeMessages(current, result.messageList));
    setHasMore(!result.isEnd && result.messageList.length > 0);
  }, [historyQuery.data]);

  const olderMessages = useMutation(
    async (startClientMsgID: string) => {
      if (!connection) throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
      const response = await connection.getHistory(startClientMsgID, PAGE_SIZE);
      if (response.errCode !== 0 || !response.data || response.data.errCode !== 0)
        throw new Error('SOCIAL_IM_HISTORY_UNAVAILABLE');
      return response.data;
    },
    {
      mutationKey: [MutationKeys.socialRoomLoadOlder, userId, roomId],
      onSuccess: (result) => {
        const existingIds = new Set(messages.map((message) => message.clientMsgID));
        const hasNewMessages = result.messageList.some(
          (message) => !existingIds.has(message.clientMsgID),
        );
        setMessages((current) => mergeMessages(current, result.messageList));
        setHasMore(!result.isEnd && hasNewMessages);
        setOlderError(false);
      },
      onError: () => setOlderError(true),
    },
  );

  const sendMessage = useMutation(
    async (text: string) => {
      if (!connection) throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
      return connection.sendText(text);
    },
    {
      mutationKey: [MutationKeys.socialRoomSendMessage, userId, roomId],
      onSuccess: (message) => {
        setMessages((current) => mergeMessages(current, [message]));
        setDraft('');
      },
    },
  );

  const oldestMessageId = messages[0]?.clientMsgID ?? '';
  const connectionLoading =
    sessionQuery.isLoading || (!!sessionQuery.data && !connection && !connectionError);
  const connectionReconnecting = !!connection && connectionState === 'reconnecting';
  const connectionReady = !!connection && connectionState === 'connected';
  const connectionFailed =
    sessionQuery.isError ||
    connectionError ||
    (!!connection && ['disconnected', 'authentication_required'].includes(connectionState));
  const historyFailed = historyQuery.isError;

  return (
    <section className="border-border-light bg-surface-secondary flex min-h-[28rem] flex-col gap-3 rounded-2xl border p-4 md:p-6">
      <h2 className="text-text-primary text-xl font-semibold">
        {localize('com_social_room_chat_title')}
      </h2>
      {connectionLoading ? (
        <p className="text-text-secondary flex items-center gap-2" role="status">
          <Spinner className="size-4" />
          {localize('com_social_room_chat_connecting')}
        </p>
      ) : null}
      {connectionReconnecting ? (
        <p className="text-text-secondary flex items-center gap-2" role="status">
          <Spinner className="size-4" />
          {localize('com_social_room_chat_reconnecting')}
        </p>
      ) : null}
      {connectionFailed ? (
        <div className="text-text-primary flex flex-wrap items-center gap-3" role="alert">
          <span>
            {localize(
              connectionRequiresReload
                ? 'com_social_room_chat_reload_required'
                : 'com_social_room_chat_connection_error',
            )}
          </span>
          {connectionRequiresReload ? (
            <Button variant="outline" onClick={() => window.location.reload()}>
              {localize('com_social_room_chat_reload')}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setConnectionError(false);
                setConnection(undefined);
                void sessionQuery.refetch().then(({ data, error }) => {
                  if (error || !data) {
                    setConnectionError(true);
                    return;
                  }
                  setConnectionAttempt((current) => current + 1);
                });
              }}
            >
              {localize('com_ui_retry')}
            </Button>
          )}
        </div>
      ) : null}
      {connection && historyQuery.isLoading ? (
        <p className="text-text-secondary" role="status">
          {localize('com_social_room_chat_loading')}
        </p>
      ) : null}
      {connection && historyFailed ? (
        <div className="text-text-primary flex flex-wrap items-center gap-3" role="alert">
          <span>{localize('com_social_room_chat_history_error')}</span>
          <Button variant="outline" onClick={() => void historyQuery.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      ) : null}
      {connection && historyQuery.data && messages.length === 0 ? (
        <p className="text-text-secondary" role="status">
          {localize('com_social_room_chat_empty')}
        </p>
      ) : null}
      {connection && connectionReady && historyQuery.data && hasMore ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            disabled={!connectionReady || olderMessages.isLoading || !oldestMessageId}
            onClick={() => {
              setOlderError(false);
              olderMessages.mutate(oldestMessageId);
            }}
          >
            {olderMessages.isLoading ? <Spinner className="size-4" /> : null}
            {localize('com_social_room_chat_load_older')}
          </Button>
          {olderError ? (
            <span className="text-text-primary" role="alert">
              {localize('com_social_room_chat_history_error')}
            </span>
          ) : null}
        </div>
      ) : null}
      <ol
        aria-label={localize('com_social_room_chat_transcript')}
        aria-live="polite"
        className="flex max-h-[50vh] min-h-40 flex-col gap-3 overflow-y-auto"
        role="log"
      >
        {messages.map((message) => (
          <li
            key={message.clientMsgID}
            className="border-border-light bg-surface-primary rounded-lg border p-3"
          >
            <div className="text-text-secondary mb-1 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {message.senderNickname || localize('com_social_room_chat_unknown_sender')}
              </span>
              <time dateTime={new Date(message.sendTime || message.createTime).toISOString()}>
                {new Date(message.sendTime || message.createTime).toLocaleString()}
              </time>
            </div>
            <p className="text-text-primary break-words whitespace-pre-wrap">
              {getMessageText(message, localize('com_social_room_chat_unsupported_message'))}
            </p>
          </li>
        ))}
      </ol>
      <form
        className="mt-auto flex flex-col gap-3 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft.trim();
          if (
            connectionReady &&
            !historyQuery.isLoading &&
            !historyQuery.isError &&
            text &&
            !sendMessage.isLoading
          )
            sendMessage.mutate(text);
        }}
      >
        <label className="flex-1">
          <span className="sr-only">{localize('com_social_room_chat_input_label')}</span>
          <textarea
            aria-label={localize('com_social_room_chat_input_label')}
            className="border-border-medium bg-surface-primary text-text-primary min-h-20 w-full resize-y rounded-md border px-3 py-2"
            disabled={
              !connectionReady ||
              historyQuery.isLoading ||
              historyQuery.isError ||
              sendMessage.isLoading
            }
            value={draft}
            onChange={(event) => {
              sendMessage.reset();
              setDraft(event.target.value);
            }}
          />
        </label>
        <Button
          type="submit"
          disabled={
            !connectionReady ||
            historyQuery.isLoading ||
            historyQuery.isError ||
            !draft.trim() ||
            sendMessage.isLoading
          }
        >
          {sendMessage.isLoading ? <Spinner className="size-4" /> : null}
          {localize('com_social_room_chat_send')}
        </Button>
      </form>
      {sendMessage.isError ? (
        <p className="text-text-primary" role="alert">
          {localize('com_social_room_chat_send_error')}
        </p>
      ) : null}
    </section>
  );
}
