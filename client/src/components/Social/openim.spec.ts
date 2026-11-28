import { getSDK, SdkEvent } from '@openim/wasm-client-sdk';
import type { SocialIMSession } from 'librechat-data-provider';
import { acquireSocialRoomConnection } from './openim';

jest.mock('@openim/wasm-client-sdk', () => ({
  SdkEvent: {
    OnConnecting: 'OnConnecting',
    OnConnectSuccess: 'OnConnectSuccess',
    OnConnectFailed: 'OnConnectFailed',
    OnKickedOffline: 'OnKickedOffline',
    OnUserTokenExpired: 'OnUserTokenExpired',
    OnUserTokenInvalid: 'OnUserTokenInvalid',
    OnRecvNewMessages: 'OnRecvNewMessages',
  },
  getSDK: jest.fn(),
  MessageViewType: { History: 1 },
  Platform: { Web: 5 },
  SessionType: { Group: 3 },
}));

type EventListener = (...args: unknown[]) => void;

function createSdk() {
  const listeners = new Map<string, Set<EventListener>>();
  const sdk = {
    on: jest.fn((event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    }),
    off: jest.fn((event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    }),
    login: jest.fn().mockResolvedValue({ errCode: 0 }),
    logout: jest.fn().mockResolvedValue({ errCode: 0 }),
    getOneConversation: jest
      .fn()
      .mockResolvedValue({ errCode: 0, data: { conversationID: 'group-conversation' } }),
    getAdvancedHistoryMessageList: jest
      .fn()
      .mockResolvedValue({ errCode: 0, data: { errCode: 0 } }),
    createTextMessage: jest.fn().mockResolvedValue({ errCode: 0, data: { clientMsgID: 'draft' } }),
    sendMessage: jest.fn().mockResolvedValue({ errCode: 0, data: { clientMsgID: 'sent' } }),
    emit: (event: string, ...args: unknown[]) => {
      listeners.get(event)?.forEach((listener) => listener(...args));
    },
  };
  return sdk;
}

const session: SocialIMSession = {
  principalId: 'user-1',
  hubAddress: 'https://hub.example.test',
  userID: 'openim-user-1',
  token: 'session-token',
  expiresInSeconds: 60,
  apiAddr: 'https://im.example.test',
  wsAddr: 'wss://im.example.test',
};

async function waitForEvent(sdk: ReturnType<typeof createSdk>, event: SdkEvent): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (sdk.on.mock.calls.some(([registeredEvent]) => registeredEvent === event)) return;
    await Promise.resolve();
  }
  throw new Error(`Expected listener for ${event}`);
}

async function flushMicrotasks(): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) await Promise.resolve();
}

describe('acquireSocialRoomConnection', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.mocked(getSDK).mockReset();
  });

  it('waits for login and OnConnectSuccess before loading the group conversation', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    await flushMicrotasks();

    expect(sdk.login).toHaveBeenCalledTimes(1);
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    sdk.emit(SdkEvent.OnConnectSuccess);

    const connection = await pending;
    expect(sdk.getOneConversation).toHaveBeenCalledTimes(1);
    await connection.release();
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnecting, expect.any(Function));
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnectSuccess, expect.any(Function));
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnectFailed, expect.any(Function));
  });

  it('treats a resolved nonzero login result as a safe login failure', async () => {
    const sdk = createSdk();
    sdk.login.mockResolvedValue({ errCode: 701 });
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    await expect(acquireSocialRoomConnection(session, 'group-1', jest.fn())).rejects.toThrow(
      'SOCIAL_IM_LOGIN_FAILED',
    );
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, {}, { errCode: '0' }])(
    'rejects an incomplete or malformed login result (%s)',
    async (result) => {
      const sdk = createSdk();
      sdk.login.mockResolvedValue(result as never);
      jest.mocked(getSDK).mockReturnValue(sdk as never);

      await expect(acquireSocialRoomConnection(session, 'group-1', jest.fn())).rejects.toThrow(
        'SOCIAL_IM_LOGIN_FAILED',
      );
      await flushMicrotasks();
      expect(sdk.getOneConversation).not.toHaveBeenCalled();
      expect(sdk.logout).toHaveBeenCalledTimes(1);
    },
  );

  it('handles a rejected login without exposing the SDK error', async () => {
    const sdk = createSdk();
    sdk.login.mockRejectedValue(new Error('synthetic raw SDK detail'));
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    await expect(acquireSocialRoomConnection(session, 'group-1', jest.fn())).rejects.toThrow(
      'SOCIAL_IM_LOGIN_FAILED',
    );
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });

  it('handles OnConnectFailed before loading the group conversation', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(sdk, SdkEvent.OnConnectFailed);
    sdk.emit(SdkEvent.OnConnectFailed);

    await expect(pending).rejects.toThrow('SOCIAL_IM_CONNECT_FAILED');
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });

  it('times out when login resolves but the WebSocket never becomes ready', async () => {
    jest.useFakeTimers();
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(
      { ...session, connectionReadyTimeoutMs: 1_000 },
      'group-1',
      jest.fn(),
    );
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1_000);
    await expect(pending).rejects.toThrow('SOCIAL_IM_CONNECT_TIMEOUT');
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });

  it('cancels an unmounted room attempt and removes its event listeners', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);
    const controller = new AbortController();

    const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn(), {
      signal: controller.signal,
    });
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    controller.abort();

    await expect(pending).rejects.toThrow('SOCIAL_IM_CONNECTION_CANCELLED');
    await flushMicrotasks();
    expect(sdk.getOneConversation).not.toHaveBeenCalled();
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnecting, expect.any(Function));
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnectSuccess, expect.any(Function));
    expect(sdk.off).toHaveBeenCalledWith(SdkEvent.OnConnectFailed, expect.any(Function));
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });

  it('does not overlap a retry with a timed-out login that later succeeds', async () => {
    jest.useFakeTimers();
    let resolveLogin!: (value: { errCode: number }) => void;
    const previousSdk = createSdk();
    previousSdk.login.mockReturnValue(
      new Promise((resolve) => {
        resolveLogin = resolve;
      }),
    );
    const nextSdk = createSdk();
    jest
      .mocked(getSDK)
      .mockReturnValueOnce(previousSdk as never)
      .mockReturnValueOnce(nextSdk as never);
    const firstAttempt = acquireSocialRoomConnection(
      { ...session, connectionReadyTimeoutMs: 1_000 },
      'group-1',
      jest.fn(),
    );
    await waitForEvent(previousSdk, SdkEvent.OnConnectSuccess);
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(firstAttempt).rejects.toThrow('SOCIAL_IM_RELOAD_REQUIRED');

    await expect(acquireSocialRoomConnection(session, 'group-1', jest.fn())).rejects.toThrow(
      'SOCIAL_IM_LOGIN_PENDING',
    );
    expect(nextSdk.login).not.toHaveBeenCalled();

    resolveLogin({ errCode: 0 });
    await jest.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(previousSdk.logout).toHaveBeenCalledTimes(1);

    const retry = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(nextSdk, SdkEvent.OnConnectSuccess);
    nextSdk.emit(SdkEvent.OnConnectSuccess);
    const connection = await retry;
    expect(nextSdk.login).toHaveBeenCalledTimes(1);
    await connection.release();
  });

  it('retries a failed logout before creating a fresh SDK session', async () => {
    const previousSdk = createSdk();
    previousSdk.logout
      .mockResolvedValueOnce({ errCode: 500 })
      .mockResolvedValueOnce({ errCode: 0 });
    const nextSdk = createSdk();
    jest
      .mocked(getSDK)
      .mockReturnValueOnce(previousSdk as never)
      .mockReturnValueOnce(nextSdk as never);

    const initial = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(previousSdk, SdkEvent.OnConnectSuccess);
    previousSdk.emit(SdkEvent.OnConnectSuccess);
    const connection = await initial;
    await expect(connection.release()).rejects.toThrow('SOCIAL_IM_LOGOUT_FAILED');

    const retry = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(nextSdk, SdkEvent.OnConnectSuccess);
    nextSdk.emit(SdkEvent.OnConnectSuccess);
    const recovered = await retry;

    expect(previousSdk.logout).toHaveBeenCalledTimes(2);
    expect(nextSdk.login).toHaveBeenCalledTimes(1);
    expect(nextSdk.getOneConversation).toHaveBeenCalledTimes(1);
    await recovered.release();
    expect(nextSdk.logout).toHaveBeenCalledTimes(1);
  });

  it('tracks reconnects and blocks history and sending until the SDK reconnects', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    sdk.emit(SdkEvent.OnConnectSuccess);
    const connection = await pending;
    const states: string[] = [];
    const unsubscribe = connection.subscribeConnectionState((state) => states.push(state));

    expect(connection.getConnectionState()).toBe('connected');
    sdk.emit(SdkEvent.OnConnectFailed);
    expect(connection.getConnectionState()).toBe('disconnected');
    sdk.emit(SdkEvent.OnConnecting);
    expect(connection.getConnectionState()).toBe('reconnecting');
    await expect(connection.getHistory('', 10)).rejects.toThrow('SOCIAL_IM_CONNECTION_UNAVAILABLE');
    await expect(connection.sendText('hello')).rejects.toThrow('SOCIAL_IM_CONNECTION_UNAVAILABLE');
    expect(sdk.createTextMessage).not.toHaveBeenCalled();

    sdk.emit(SdkEvent.OnConnectSuccess);
    expect(connection.getConnectionState()).toBe('connected');
    expect(states).toEqual(['disconnected', 'reconnecting', 'connected']);
    await expect(connection.sendText('hello')).resolves.toEqual({
      clientMsgID: 'sent',
    });

    unsubscribe();
    await connection.release();
  });

  it('ends an automatic reconnect wait after the configured readiness timeout', async () => {
    jest.useFakeTimers();
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(
      { ...session, connectionReadyTimeoutMs: 1_000 },
      'group-1',
      jest.fn(),
    );
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    sdk.emit(SdkEvent.OnConnectSuccess);
    const connection = await pending;
    sdk.emit(SdkEvent.OnConnecting);
    expect(connection.getConnectionState()).toBe('reconnecting');

    await jest.advanceTimersByTimeAsync(1_000);
    expect(connection.getConnectionState()).toBe('disconnected');

    sdk.emit(SdkEvent.OnConnecting);
    sdk.emit(SdkEvent.OnConnectSuccess);
    expect(connection.getConnectionState()).toBe('connected');
    await connection.release();
  });

  it('does not call logout after the SDK reports that it kicked the session offline', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);

    const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn());
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    sdk.emit(SdkEvent.OnConnectSuccess);
    const connection = await pending;
    const states: string[] = [];
    const unsubscribe = connection.subscribeConnectionState((state) => states.push(state));

    sdk.emit(SdkEvent.OnKickedOffline);
    expect(connection.getConnectionState()).toBe('authentication_required');
    await connection.release();

    expect(states).toEqual(['authentication_required', 'closed']);
    expect(sdk.logout).not.toHaveBeenCalled();
    unsubscribe();
  });

  it.each([SdkEvent.OnUserTokenExpired, SdkEvent.OnUserTokenInvalid])(
    'keeps the session unavailable after %s until a fresh login',
    async (event) => {
      const sdk = createSdk();
      jest.mocked(getSDK).mockReturnValue(sdk as never);

      const pending = acquireSocialRoomConnection(session, 'group-1', jest.fn());
      await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
      sdk.emit(SdkEvent.OnConnectSuccess);
      const connection = await pending;

      sdk.emit(event);
      expect(connection.getConnectionState()).toBe('authentication_required');
      sdk.emit(SdkEvent.OnConnecting);
      sdk.emit(SdkEvent.OnConnectSuccess);
      sdk.emit(SdkEvent.OnConnectFailed);

      expect(connection.getConnectionState()).toBe('authentication_required');
      await expect(connection.getHistory('', 10)).rejects.toThrow(
        'SOCIAL_IM_CONNECTION_UNAVAILABLE',
      );
      await expect(connection.sendText('hello')).rejects.toThrow(
        'SOCIAL_IM_CONNECTION_UNAVAILABLE',
      );
      expect(sdk.createTextMessage).not.toHaveBeenCalled();

      await connection.release();
      expect(sdk.logout).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a shared message listener active until all of its leases are released', async () => {
    const sdk = createSdk();
    jest.mocked(getSDK).mockReturnValue(sdk as never);
    const listener = jest.fn();

    const firstAttempt = acquireSocialRoomConnection(session, 'group-1', listener);
    await waitForEvent(sdk, SdkEvent.OnConnectSuccess);
    sdk.emit(SdkEvent.OnConnectSuccess);
    const first = await firstAttempt;
    const second = await acquireSocialRoomConnection(session, 'group-1', listener);

    await first.release();
    sdk.emit(SdkEvent.OnRecvNewMessages, { data: [] });
    expect(listener).toHaveBeenCalledTimes(1);

    await second.release();
    expect(sdk.logout).toHaveBeenCalledTimes(1);
  });
});
