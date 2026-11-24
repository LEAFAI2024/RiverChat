import { CbEvents, getSDK, MessageViewType, Platform, SessionType } from '@openim/wasm-client-sdk';
import type { MessageItem, WSEvent } from '@openim/wasm-client-sdk/lib/types/entity';
import type { SocialIMSession } from 'librechat-data-provider';

type MessageListener = (messages: MessageItem[]) => void;
type OpenIMSDK = ReturnType<typeof getSDK>;

type ActiveClient = {
  userId: string;
  sdk: OpenIMSDK;
  listeners: Set<MessageListener>;
  leases: number;
  receiveMessages: (event: WSEvent<MessageItem[]>) => void;
};

export type SocialRoomConnection = {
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

export function acquireSocialRoomConnection(
  session: SocialIMSession,
  groupId: string,
  listener: MessageListener,
): Promise<SocialRoomConnection> {
  return serialize(async () => {
    if (logoutPendingClient) {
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
        leases: 0,
        receiveMessages,
      };
      sdk.on(CbEvents.OnRecvNewMessages, client.receiveMessages);
      activeClient = client;
      try {
        await sdk.login({
          userID: session.userID,
          token: session.token,
          platformID: Platform.Web,
          apiAddr: session.apiAddr,
          wsAddr: session.wsAddr,
        });
      } catch {
        sdk.off(CbEvents.OnRecvNewMessages, client.receiveMessages);
        activeClient = undefined;
        throw new Error('SOCIAL_IM_LOGIN_FAILED');
      }
    }

    const client = activeClient;
    if (!client) throw new Error('SOCIAL_IM_SESSION_UNAVAILABLE');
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
    if (conversation.errCode !== 0 || !conversation.data?.conversationID) {
      if (client.leases === 0) await stopClient(client);
      throw new Error('SOCIAL_IM_CONVERSATION_UNAVAILABLE');
    }

    client.listeners.add(listener);
    client.leases += 1;
    let released = false;
    return {
      getHistory: (startClientMsgID, count) =>
        serialize(async () => {
          if (released) throw new Error('SOCIAL_IM_CONNECTION_CLOSED');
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
          client.listeners.delete(listener);
          client.leases = Math.max(0, client.leases - 1);
          if (client.leases === 0) await stopClient(client);
        }),
    };
  });
}

async function stopClient(client: ActiveClient): Promise<void> {
  if (activeClient !== client && logoutPendingClient !== client) return;
  if (activeClient === client) {
    client.sdk.off(CbEvents.OnRecvNewMessages, client.receiveMessages);
    activeClient = undefined;
  }
  try {
    const result = await client.sdk.logout();
    if (result.errCode !== 0) throw new Error('SOCIAL_IM_LOGOUT_FAILED');
    if (logoutPendingClient === client) logoutPendingClient = undefined;
  } catch {
    logoutPendingClient = client;
    throw new Error('SOCIAL_IM_LOGOUT_FAILED');
  }
}
