import { SdkEvent, getSDK, MessageViewType, Platform, SessionType } from '@openim/wasm-client-sdk';
import {
  DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS,
  MAX_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS,
  MIN_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS,
} from 'librechat-data-provider';
import type { MessageItem, WSEvent } from '@openim/wasm-client-sdk/lib/types/entity';
import type { SocialIMSession } from 'librechat-data-provider';

type MessageListener = (messages: MessageItem[]) => void;
export type SocialRoomConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'authentication_required'
  | 'closed';
type ConnectionStateListener = (state: SocialRoomConnectionState) => void;
type OpenIMSDK = ReturnType<typeof getSDK>;

type ActiveClient = {
  userId: string;
  sdk: OpenIMSDK;
  listeners: Set<MessageListener>;
  listenerCounts: Map<MessageListener, number>;
  hasConnected: boolean;
  connectionState: SocialRoomConnectionState;
  connectionStateListeners: Set<ConnectionStateListener>;
  leases: number;
  receiveMessages: (event: WSEvent<MessageItem[]>) => void;
  connectionEventCleanups: Array<() => void>;
  loginSettled: boolean;
  loginSettlement: Promise<void>;
  cleanupScheduled: boolean;
  sdkSessionEnded: boolean;
  authenticationRequired: boolean;
};

type AcquireOptions = {
  signal?: AbortSignal;
};

type ConnectionAttempt = {
  promise: Promise<void>;
  loginSettlement: Promise<void>;
};

export type SocialRoomConnection = {
  getConnectionState: () => SocialRoomConnectionState;
  subscribeConnectionState: (listener: ConnectionStateListener) => () => void;
  getHistory: (
    startClientMsgID: string,
    count: number,
  ) => ReturnType<OpenIMSDK['getAdvancedHistoryMessageList']>;
  sendText: (text: string) => Promise<MessageItem>;
  release: () => Promise<void>;
};

let activeClient: ActiveClient | undefined;
let sdkQueue: Promise<void> = Promise.resolve();
let logoutPendingClient: ActiveClient | undefined;

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = sdkQueue.then(operation, operation);
  sdkQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function runtimeAsset(name: string): string {
  return new URL(`assets/openim/${name}`, document.baseURI).toString();
}

function connectionReadyTimeoutMs(session: SocialIMSession): number {
  const configured = session.connectionReadyTimeoutMs;
  if (
    typeof configured === 'number' &&
    Number.isInteger(configured) &&
    configured >= MIN_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS &&
    configured <= MAX_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS
  ) {
    return configured;
  }
  return DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS;
}

function isSuccessfulLoginResult(result: unknown): boolean {
  if (!result || typeof result !== 'object' || !('errCode' in result)) return false;
  return (result as { errCode?: unknown }).errCode === 0;
}

function setConnectionState(client: ActiveClient, state: SocialRoomConnectionState): void {
  if (client.connectionState === state) return;
  client.connectionState = state;
  client.connectionStateListeners.forEach((listener) => {
    try {
      listener(state);
    } catch {
      // A UI listener must not disrupt the shared SDK lifecycle.
    }
  });
}

function removeConnectionEventListeners(client: ActiveClient): void {
  client.connectionEventCleanups.forEach((cleanup) => cleanup());
  client.connectionEventCleanups = [];
}

function safelyRemoveListener<Event extends SdkEvent>(
  sdk: OpenIMSDK,
  event: Event,
  listener: (...args: never[]) => void,
): void {
  try {
    sdk.off(event, listener as never);
  } catch {
    // Listener removal is best-effort so SDK errors never mask the safe room status.
  }
}

function startConnectionAttempt(
  client: ActiveClient,
  session: SocialIMSession,
  signal?: AbortSignal,
): ConnectionAttempt {
  let resolveAttempt!: () => void;
  let rejectAttempt!: (error: Error) => void;
  let resolveLoginSettlement!: () => void;
  let settled = false;
  let loginReady = false;
  let socketReady = false;
  // Assigned after the connection listeners are attached below.
  // eslint-disable-next-line prefer-const
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimeout: ReturnType<typeof setTimeout> | undefined;

  const promise = new Promise<void>((resolve, reject) => {
    resolveAttempt = resolve;
    rejectAttempt = reject;
  });
  const loginSettlement = new Promise<void>((resolve) => {
    resolveLoginSettlement = resolve;
  });

  const onConnecting = () => {
    if (client.sdkSessionEnded || client.authenticationRequired) return;
    if (!client.hasConnected) {
      setConnectionState(client, 'connecting');
      return;
    }
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    setConnectionState(client, 'reconnecting');
    reconnectTimeout = setTimeout(() => {
      if (client.connectionState === 'reconnecting') setConnectionState(client, 'disconnected');
    }, connectionReadyTimeoutMs(session));
  };
  const onConnected = () => {
    if (client.sdkSessionEnded || client.authenticationRequired) return;
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    reconnectTimeout = undefined;
    socketReady = true;
    client.hasConnected = true;
    setConnectionState(client, 'connected');
    settleWhenReady();
  };
  const onConnectFailed = () => {
    if (client.sdkSessionEnded || client.authenticationRequired) return;
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    reconnectTimeout = undefined;
    setConnectionState(client, 'disconnected');
    finish(new Error('SOCIAL_IM_CONNECT_FAILED'));
  };
  const onAuthenticationRequired = () => {
    client.authenticationRequired = true;
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    reconnectTimeout = undefined;
    setConnectionState(client, 'authentication_required');
    finish(new Error('SOCIAL_IM_AUTHENTICATION_REQUIRED'));
  };
  const onKickedOffline = () => {
    client.sdkSessionEnded = true;
    onAuthenticationRequired();
  };
  const onAbort = () => finish(new Error('SOCIAL_IM_CONNECTION_CANCELLED'));

  function cleanup(): void {
    if (timeout) clearTimeout(timeout);
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    signal?.removeEventListener('abort', onAbort);
  }

  function finish(error?: Error): void {
    if (settled) return;
    settled = true;
    cleanup();
    if (error) rejectAttempt(error);
    else resolveAttempt();
  }

  function settleWhenReady(): void {
    if (loginReady && socketReady) finish();
  }

  client.loginSettled = false;
  const connectionEvents: Array<[SdkEvent, () => void]> = [
    [SdkEvent.OnConnecting, onConnecting],
    [SdkEvent.OnConnectSuccess, onConnected],
    [SdkEvent.OnConnectFailed, onConnectFailed],
    [SdkEvent.OnKickedOffline, onKickedOffline],
    [SdkEvent.OnUserTokenExpired, onAuthenticationRequired],
    [SdkEvent.OnUserTokenInvalid, onAuthenticationRequired],
  ];
  connectionEvents.forEach(([event, listener]) => {
    client.sdk.on(event, listener);
    client.connectionEventCleanups.push(() => safelyRemoveListener(client.sdk, event, listener));
  });
  timeout = setTimeout(
    () => finish(new Error('SOCIAL_IM_CONNECT_TIMEOUT')),
    connectionReadyTimeoutMs(session),
  );
  signal?.addEventListener('abort', onAbort, { once: true });

  const loginRequest = Promise.resolve().then(() => {
    if (signal?.aborted) throw new Error('SOCIAL_IM_CONNECTION_CANCELLED');
    return client.sdk.login({
      userID: session.userID,
      token: session.token,
      platformID: Platform.Web,
      apiAddr: session.apiAddr,
      wsAddr: session.wsAddr,
    });
  });

  void loginRequest.then(
    (result) => {
      client.loginSettled = true;
      resolveLoginSettlement();
      if (!isSuccessfulLoginResult(result)) {
        finish(new Error('SOCIAL_IM_LOGIN_FAILED'));
        return;
      }
      loginReady = true;
      settleWhenReady();
    },
    () => {
      client.loginSettled = true;
      resolveLoginSettlement();
      finish(
        new Error(signal?.aborted ? 'SOCIAL_IM_CONNECTION_CANCELLED' : 'SOCIAL_IM_LOGIN_FAILED'),
      );
    },
  );

  if (signal?.aborted) onAbort();
  return { promise, loginSettlement };
}

function scheduleClientCleanup(client: ActiveClient): void {
  if (client.cleanupScheduled) return;
  client.cleanupScheduled = true;
  void client.loginSettlement.then(() => {
    void serialize(() => stopClient(client)).catch(() => undefined);
  });
}

export function acquireSocialRoomConnection(
  session: SocialIMSession,
  groupId: string,
  listener: MessageListener,
  options: AcquireOptions = {},
): Promise<SocialRoomConnection> {
  return serialize(async () => {
    const { signal } = options;
    if (signal?.aborted) throw new Error('SOCIAL_IM_CONNECTION_CANCELLED');
    if (logoutPendingClient) {
      if (!logoutPendingClient.loginSettled) throw new Error('SOCIAL_IM_LOGIN_PENDING');
      try {
        await stopClient(logoutPendingClient);
      } catch {
        throw new Error('SOCIAL_IM_RELOAD_REQUIRED');
      }
    }
    if (activeClient && activeClient.userId !== session.principalId) {
      throw new Error('SOCIAL_IM_SESSION_CONFLICT');
    }

    if (!activeClient) {
      const sdk = getSDK({
        coreWasmPath: runtimeAsset('openIM.wasm'),
        sqlWasmPath: runtimeAsset('sql-wasm.wasm'),
        debug: false,
      });
      const listeners = new Set<MessageListener>();
      const receiveMessages = (event: WSEvent<MessageItem[]>) => {
        listeners.forEach((receive) => receive(event.data));
      };
      const client: ActiveClient = {
        userId: session.principalId,
        sdk,
        listeners,
        listenerCounts: new Map(),
        hasConnected: false,
        connectionState: 'connecting',
        connectionStateListeners: new Set(),
        leases: 0,
        receiveMessages,
        connectionEventCleanups: [],
        loginSettled: true,
        loginSettlement: Promise.resolve(),
        cleanupScheduled: false,
        sdkSessionEnded: false,
        authenticationRequired: false,
      };
      sdk.on(SdkEvent.OnRecvNewMessages, client.receiveMessages);
      activeClient = client;
      const attempt = startConnectionAttempt(client, session, signal);
      client.loginSettlement = attempt.loginSettlement;
      try {
        await attempt.promise;
      } catch (error) {
        safelyRemoveListener(sdk, SdkEvent.OnRecvNewMessages, client.receiveMessages);
        if (activeClient === client) activeClient = undefined;
        logoutPendingClient = client;
        scheduleClientCleanup(client);
        if (
          !client.loginSettled &&
          error instanceof Error &&
          error.message === 'SOCIAL_IM_CONNECT_TIMEOUT'
        ) {
          throw new Error('SOCIAL_IM_RELOAD_REQUIRED');
        }
        throw error;
      }
    }

    const client = activeClient;
    if (!client) throw new Error('SOCIAL_IM_SESSION_UNAVAILABLE');
    if (client.connectionState !== 'connected') {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
    }
    let conversation: Awaited<ReturnType<typeof client.sdk.getOneConversation>>;
    try {
      conversation = await client.sdk.getOneConversation({
        sourceID: groupId,
        sessionType: SessionType.Group,
      });
    } catch {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONVERSATION_UNAVAILABLE');
    }
    if (signal?.aborted) {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONNECTION_CANCELLED');
    }
    if (client.connectionState !== 'connected') {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
    }
    if (conversation.errCode !== 0 || !conversation.data?.conversationID) {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONVERSATION_UNAVAILABLE');
    }

    client.listeners.add(listener);
    client.listenerCounts.set(listener, (client.listenerCounts.get(listener) ?? 0) + 1);
    client.leases += 1;
    let released = false;
    return {
      getConnectionState: () => client.connectionState,
      subscribeConnectionState: (stateListener) => {
        client.connectionStateListeners.add(stateListener);
        return () => client.connectionStateListeners.delete(stateListener);
      },
      getHistory: (startClientMsgID, count) =>
        serialize(async () => {
          if (released) throw new Error('SOCIAL_IM_CONNECTION_CLOSED');
          if (client.connectionState !== 'connected')
            throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
          return client.sdk.getAdvancedHistoryMessageList({
            count,
            viewType: MessageViewType.History,
            startClientMsgID,
            conversationID: conversation.data.conversationID,
          });
        }),
      sendText: (text) =>
        serialize(async () => {
          if (released) throw new Error('SOCIAL_IM_CONNECTION_CLOSED');
          if (client.connectionState !== 'connected')
            throw new Error('SOCIAL_IM_CONNECTION_UNAVAILABLE');
          const draft = await client.sdk.createTextMessage(text);
          if (draft.errCode !== 0 || !draft.data)
            throw new Error('SOCIAL_IM_MESSAGE_CREATE_FAILED');
          const sent = await client.sdk.sendMessage({
            recvID: '',
            groupID: groupId,
            message: draft.data,
          });
          if (sent.errCode !== 0 || !sent.data) throw new Error('SOCIAL_IM_MESSAGE_SEND_FAILED');
          return sent.data;
        }),
      release: () =>
        serialize(async () => {
          if (released) return;
          released = true;
          const listenerCount = client.listenerCounts.get(listener) ?? 0;
          if (listenerCount <= 1) {
            client.listenerCounts.delete(listener);
            client.listeners.delete(listener);
          } else {
            client.listenerCounts.set(listener, listenerCount - 1);
          }
          client.leases = Math.max(0, client.leases - 1);
          if (client.leases === 0) await stopClient(client);
        }),
    };
  });
}

async function stopClient(client: ActiveClient): Promise<void> {
  if (activeClient !== client && logoutPendingClient !== client) return;
  if (!client.loginSettled) throw new Error('SOCIAL_IM_LOGIN_PENDING');
  if (activeClient === client) {
    safelyRemoveListener(client.sdk, SdkEvent.OnRecvNewMessages, client.receiveMessages);
    removeConnectionEventListeners(client);
    setConnectionState(client, 'closed');
    activeClient = undefined;
  } else {
    removeConnectionEventListeners(client);
    setConnectionState(client, 'closed');
  }
  if (client.sdkSessionEnded) {
    if (logoutPendingClient === client) logoutPendingClient = undefined;
    client.cleanupScheduled = false;
    return;
  }
  try {
    const result = await client.sdk.logout();
    if (result.errCode !== 0) throw new Error('SOCIAL_IM_LOGOUT_FAILED');
    if (logoutPendingClient === client) logoutPendingClient = undefined;
    client.cleanupScheduled = false;
  } catch {
    logoutPendingClient = client;
    throw new Error('SOCIAL_IM_LOGOUT_FAILED');
  }
}
