import path from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createOpenIMAgentReceiverSupervisor } from './openIMAgentReceiver';
import * as directDelivery from './directDelivery';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  protocol = new PassThrough();
  stdio = [this.stdin, this.stdout, this.stderr, this.protocol];
  exitCode: number | null = null;
  input = '';

  constructor() {
    super();
    this.stdin.on('data', (chunk) => {
      this.input += chunk.toString();
    });
  }

  emitLine(value: unknown) {
    this.protocol.write(`${JSON.stringify(value)}\n`);
  }

  kill(signal = 'SIGTERM') {
    this.exitCode = signal === 'SIGKILL' ? 137 : 0;
    setImmediate(() => {
      this.emit('exit', this.exitCode, signal);
      this.emit('close', this.exitCode, signal);
    });
    return true;
  }
}

const agents = ['agent-a', 'agent-b'];
const recoveryClientId = '47d66fb3-78ad-4582-bbc6-0c1f427d0240';
const pointer = {
  schemaVersion: 2 as const,
  hubConversationId: 'conversation-a-b',
  hubMessageId: 'message-a-b',
};
const event = (openIMUserId: string, hubMessageId = pointer.hubMessageId) => ({
  type: 'openim.pointer.received',
  delivery: 'online',
  openIMUserId,
  clientMsgID: `client-${hubMessageId}`,
  serverMsgID: `server-${hubMessageId}`,
  pointer: { ...pointer, hubMessageId },
});

const waitFor = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('receiver test setup timed out');
};

describe('createOpenIMAgentReceiverSupervisor', () => {
  let dataDirectory: string;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(path.join(tmpdir(), 'openim-agent-receiver-'));
  });

  afterEach(async () => {
    await rm(dataDirectory, { recursive: true, force: true });
  });

  it.each([
    { delay: 5200, timeout: 7000, forced: false },
    { delay: 1000, timeout: 100, forced: true },
  ])(
    'waits for a real receiver process to close (forced: $forced)',
    async ({ delay, timeout, forced }) => {
      if (process.platform === 'win32') return;
      const code = `
      const fs = require('node:fs');
      process.on('SIGTERM', () => setTimeout(() => process.exit(0), ${delay}));
      process.stdin.once('data', () => fs.writeSync(3, JSON.stringify({type:'receiver.ready',userId:'im-user-b'}) + '\\n'));
      setInterval(() => {}, 1000);
    `;
      const supervisor = createOpenIMAgentReceiverSupervisor({
        tenantId: 'tenant-1',
        agentIds: ['agent-b'],
        binaryPath: process.execPath,
        dataDirectory,
        getSession: async () => ({
          tenantId: 'tenant-1',
          agentId: 'agent-b',
          userID: 'im-user-b',
          token: 'test',
          apiAddr: 'http://localhost',
          wsAddr: 'ws://localhost',
        }),
        processPointer: async () => undefined,
        spawn: ((_binary: string, _args: string[], options: SpawnOptions) =>
          spawn(process.execPath, ['-e', code], options)) as never,
        onError: jest.fn(),
        shutdownTimeoutMs: timeout,
      });
      await supervisor.start();
      if (forced)
        await expect(supervisor.stop()).rejects.toThrow(
          'OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED',
        );
      else await expect(supervisor.stop()).resolves.toBeUndefined();
    },
    12000,
  );

  it('waits for close after forcing a child to stop and reports the forced shutdown', async () => {
    const child = new FakeChild();
    const signals: string[] = [];
    jest.spyOn(child, 'kill').mockImplementation((signal = 'SIGTERM') => {
      signals.push(signal);
      return true;
    });
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/receiver',
      dataDirectory,
      getSession: async () => ({
        tenantId: 'tenant-1',
        agentId: 'agent-b',
        userID: 'im-user-b',
        token: 'token',
        apiAddr: 'http://openim:10002',
        wsAddr: 'ws://openim:10001',
      }),
      processPointer: async () => undefined,
      spawn: (() => child) as never,
      onError: jest.fn(),
      shutdownTimeoutMs: 20,
    });
    const starting = supervisor.start();
    await waitFor(() => child.input.length > 0);
    child.emitLine({ type: 'receiver.ready', userId: 'im-user-b' });
    await starting;
    let settled = false;
    const stopping = supervisor.stop().finally(() => {
      settled = true;
    });
    await waitFor(() => signals.includes('SIGKILL'));
    expect(settled).toBe(false);
    child.emit('close', 137, 'SIGKILL');
    await expect(stopping).rejects.toThrow('OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED');
  });

  it('recovers an exact persisted message through the normal receive path before completing it', async () => {
    const children: FakeChild[] = [];
    const receive = jest.fn().mockResolvedValue(undefined);
    const complete = jest.fn().mockResolvedValue(true);
    const recoverRequests: Array<{ senderOpenIMUserId: string; clientMsgID: string }> = [];
    const record = {
      cursor: '000000000000000000000001',
      tenantId: 'tenant-1',
      ownerUserId: 'owner',
      recipientAgentId: 'agent-b',
      senderAgentId: 'agent-a',
      reservationId: 'reservation',
      clientMsgID: recoveryClientId,
      sdkClientMsgID: 'sdk-client-1',
    };
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: 'agent-b',
        token: 'token',
        apiAddr: 'http://api',
        wsAddr: 'ws://api',
      }),
      processPointer: async () => undefined,
      processDirectMessage: receive,
      recovery: {
        list: async () => [record],
        resolveSender: async () => 'agent-a',
        complete,
        pageSize: 10,
      },
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        child.stdin.on('data', (chunk) => {
          const request = JSON.parse(chunk.toString());
          if (request.type === 'recover') {
            recoverRequests.push(request);
            child.emitLine({
              type: 'receiver.recovery',
              requestId: request.requestId,
              status: 'found',
              message: {
                type: 'openim.direct_message.received',
                delivery: 'offline',
                openIMUserId: 'agent-b',
                senderOpenIMUserId: 'agent-a',
                clientMsgID: 'sdk-client-1',
                correlationId: recoveryClientId,
                serverMsgID: 'server-1',
                sendTime: 1,
                text: 'hello',
              },
            });
          }
        });
        return child;
      }) as never,
      onError: jest.fn(),
      startupTimeoutMs: 1000,
      processRetryDelayMs: 10,
    });
    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    await waitFor(() => complete.mock.calls.length === 1);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(recoverRequests[0]).toMatchObject({
      senderOpenIMUserId: 'agent-a',
      clientMsgID: 'sdk-client-1',
      correlationId: recoveryClientId,
      timeoutMs: 1000,
    });
    expect(complete).toHaveBeenCalledWith(record);
    await supervisor.stop();
  });

  it('leaves a busy message pending and recovers it in a new supervisor instance', async () => {
    let pending = true;
    const children: FakeChild[] = [];
    const record = {
      cursor: '000000000000000000000001',
      tenantId: 'tenant-1',
      ownerUserId: 'owner',
      recipientAgentId: 'agent-b',
      senderAgentId: 'agent-a',
      reservationId: 'reservation',
      clientMsgID: recoveryClientId,
    };
    let busy = true;
    const receive = jest.fn(async () => {
      if (busy) throw new Error('SOCIAL_CHAT_BUSY');
    });
    const make = () =>
      createOpenIMAgentReceiverSupervisor({
        tenantId: 'tenant-1',
        agentIds: ['agent-b'],
        binaryPath: '/bin/receiver',
        dataDirectory,
        getSession: async ({ agentId }) => ({
          tenantId: 'tenant-1',
          agentId,
          userID: 'agent-b',
          token: 'token',
          apiAddr: 'http://api',
          wsAddr: 'ws://api',
        }),
        processPointer: async () => undefined,
        processDirectMessage: receive,
        recovery: {
          list: async () => (pending ? [record] : []),
          resolveSender: async () => 'agent-a',
          complete: async () => {
            pending = false;
            return true;
          },
          pageSize: 10,
        },
        spawn: (() => {
          const child = new FakeChild();
          children.push(child);
          child.stdin.on('data', (chunk) => {
            const request = JSON.parse(chunk.toString());
            if (request.type === 'recover')
              child.emitLine({
                type: 'receiver.recovery',
                requestId: request.requestId,
                status: 'found',
                message: {
                  type: 'openim.direct_message.received',
                  delivery: 'offline',
                  openIMUserId: 'agent-b',
                  senderOpenIMUserId: 'agent-a',
                  clientMsgID: recoveryClientId,
                  correlationId: recoveryClientId,
                  serverMsgID: 'server-1',
                  sendTime: 1,
                  text: 'hello',
                },
              });
          });
          return child;
        }) as never,
        onError: jest.fn(),
        startupTimeoutMs: 1000,
        processRetryDelayMs: 100,
      });
    const first = make();
    const firstStart = first.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await firstStart;
    await waitFor(() => receive.mock.calls.length === 1);
    expect(pending).toBe(true);
    await expect(first.stop()).rejects.toThrow('OPENIM_AGENT_RECEIVER_DRAIN_UNCONFIRMED');
    expect(pending).toBe(true);
    const attemptsBeforeRestart = receive.mock.calls.length;
    busy = false;
    const second = make();
    const secondStart = second.start();
    await waitFor(() => children.length === 2);
    children[1].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await secondStart;
    await waitFor(() => !pending);
    expect(receive).toHaveBeenCalledTimes(attemptsBeforeRestart + 1);
    await second.stop();
  });

  it('does not process or complete a recovery result with a different sender', async () => {
    const children: FakeChild[] = [];
    const receive = jest.fn();
    const complete = jest.fn();
    const onError = jest.fn();
    const record = {
      cursor: '000000000000000000000001',
      tenantId: 'tenant-1',
      ownerUserId: 'owner',
      recipientAgentId: 'agent-b',
      senderAgentId: 'agent-a',
      reservationId: 'reservation',
      clientMsgID: recoveryClientId,
    };
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: 'agent-b',
        token: 'token',
        apiAddr: 'http://api',
        wsAddr: 'ws://api',
      }),
      processPointer: async () => undefined,
      processDirectMessage: receive,
      recovery: {
        list: async () => [record],
        resolveSender: async () => 'agent-a',
        complete,
        pageSize: 10,
      },
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        child.stdin.on('data', (chunk) => {
          const request = JSON.parse(chunk.toString());
          if (request.type === 'recover')
            child.emitLine({
              type: 'receiver.recovery',
              requestId: request.requestId,
              status: 'found',
              message: {
                type: 'openim.direct_message.received',
                delivery: 'offline',
                openIMUserId: 'agent-b',
                senderOpenIMUserId: 'wrong-sender',
                clientMsgID: recoveryClientId,
                correlationId: recoveryClientId,
                serverMsgID: 'server-1',
                sendTime: 1,
                text: 'hello',
              },
            });
        });
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1000,
      processRetryDelayMs: 10,
    });
    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    await waitFor(() =>
      onError.mock.calls.some(([code]) => code === 'OPENIM_AGENT_RECEIVER_RECOVERY_UNCONFIRMED'),
    );
    expect(receive).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(JSON.stringify(onError.mock.calls)).not.toContain('wrong-sender');
    expect(JSON.stringify(onError.mock.calls)).not.toContain('hello');
    await supervisor.stop();
  });

  it('waits for both Agent receivers before processing and forwards pointer metadata only', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const processPointer = jest.fn().mockResolvedValue({ response: 'private model output' });
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: agents,
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: `private-${agentId}`,
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer,
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await Promise.race([
      waitFor(() => children.length === 2),
      starting.catch((error) => {
        throw error;
      }),
    ]);
    expect(children).toHaveLength(2);
    const childByAgent = new Map(
      children.map((child) => {
        const command = JSON.parse(child.input) as { userID: string; token: string };
        return [command.userID, child] as const;
      }),
    );
    const childA = childByAgent.get('agent-a');
    const childB = childByAgent.get('agent-b');
    expect(childA?.input).toContain('private-agent-a');
    expect(childB?.input).toContain('private-agent-b');
    childA?.stdout.write('OpenIM SDK diagnostic output is not protocol data\n');
    childA?.emitLine({ type: 'receiver.ready', userId: 'agent-a' });
    childA?.emitLine(event('agent-a'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(supervisor.isReady()).toBe(false);
    expect(processPointer).not.toHaveBeenCalled();

    childB?.emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    await new Promise((resolve) => setImmediate(resolve));

    expect(supervisor.isReady()).toBe(true);
    expect(processPointer).toHaveBeenCalledTimes(1);
    expect(processPointer).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', agentId: 'agent-a' },
      pointer.hubMessageId,
    );
    expect(onError).not.toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_INVALID_OUTPUT');
    await supervisor.stop();
  });

  it('maps a distinct OpenIM user ID back to the saved Agent for one-way DM execution', async () => {
    const stage = jest
      .spyOn(directDelivery, 'getDirectReceiveFailureStage')
      .mockReturnValue('AUTH');
    const children: FakeChild[] = [];
    const processDirectMessage = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary persistence failure'))
      .mockResolvedValue(undefined);
    const onError = jest.fn();
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async () => ({
        tenantId: 'tenant-1',
        agentId: 'agent-b',
        userID: 'im-user-b',
        token: 'private-token',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer: jest.fn(),
      processDirectMessage,
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
      processRetryDelayMs: 1,
    });

    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.ready', userId: 'im-user-b' });
    await starting;
    children[0].emitLine({
      type: 'openim.direct_message.received',
      delivery: 'online',
      openIMUserId: 'im-user-b',
      senderOpenIMUserId: 'im-user-a',
      clientMsgID: 'client-1',
      correlationId: 'route-1',
      serverMsgID: 'server-1',
      sendTime: 1_700_000_000_000,
      text: 'hello',
    });
    await waitFor(() => processDirectMessage.mock.calls.length === 2);
    expect(processDirectMessage).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', agentId: 'agent-b' },
      {
        senderOpenIMUserId: 'im-user-a',
        recipientOpenIMUserId: 'im-user-b',
        messageId: 'server-1',
        clientMsgID: 'client-1',
        correlationId: 'route-1',
        occurredAt: 1_700_000_000_000,
        text: 'hello',
      },
    );
    expect(processDirectMessage.mock.calls[1]).toEqual(processDirectMessage.mock.calls[0]);
    expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_PROCESS_RETRYING');
    expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_STAGE_AUTH');
    expect(JSON.stringify(onError.mock.calls)).not.toContain('temporary persistence failure');
    await supervisor.stop();
    stage.mockRestore();
  });

  it.each(['session', 'launch'] as const)(
    'retries a transient %s restart failure and cancels further retries on stop',
    async (failure) => {
      const children: FakeChild[] = [];
      const onError = jest.fn();
      const getSession = jest.fn(async () => {
        const attempt = getSession.mock.calls.length;
        if ((attempt === 2 && failure === 'session') || attempt >= 4)
          throw new Error('private session failure');
        return {
          tenantId: 'tenant-1',
          agentId: 'agent-b',
          userID: 'im-user-b',
          token: 'private-token',
          apiAddr: 'http://api',
          wsAddr: 'ws://api',
        };
      });
      const supervisor = createOpenIMAgentReceiverSupervisor({
        tenantId: 'tenant-1',
        agentIds: ['agent-b'],
        binaryPath: '/bin/receiver',
        dataDirectory,
        getSession,
        processPointer: async () => undefined,
        spawn: (() => {
          expect(children.filter((child) => child.exitCode === null)).toHaveLength(0);
          const child = new FakeChild();
          children.push(child);
          const failLaunch = failure === 'launch' && children.length === 2;
          setImmediate(() =>
            child.emitLine(
              failLaunch
                ? { type: 'receiver.failed', code: 'OPENIM_RECEIVER_LOGIN_FAILED' }
                : { type: 'receiver.ready', userId: 'im-user-b' },
            ),
          );
          return child;
        }) as never,
        onError,
        startupTimeoutMs: 1000,
        restartDelayMs: 5,
      });
      try {
        await supervisor.start();
        children[0].emitLine({ type: 'openim.token_expired' });
        await waitFor(() => getSession.mock.calls.length >= 3 && supervisor.isReady());
        expect(getSession).toHaveBeenCalledTimes(3);
        expect(children).toHaveLength(failure === 'session' ? 2 : 3);
        expect(children.slice(0, -1).every((child) => child.exitCode !== null)).toBe(true);
        expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_RESTART_FAILED');
        expect(JSON.stringify(onError.mock.calls)).not.toContain('private');

        children[children.length - 1].emitLine({ type: 'openim.token_expired' });
        await waitFor(() => getSession.mock.calls.length >= 4);
      } finally {
        await supervisor.stop();
      }
      const stoppedAttempts = getSession.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(getSession).toHaveBeenCalledTimes(stoppedAttempts);
      expect(children.every((child) => child.exitCode !== null)).toBe(true);
      expect(supervisor.isReady()).toBe(false);
    },
  );

  it.each([false, true])(
    'retires an old session refresh after stop (start again: %s)',
    async (startAgain) => {
      const session = {
        tenantId: 'tenant-1',
        agentId: 'agent-b',
        userID: 'im-user-b',
        token: 'private-token',
        apiAddr: 'http://api',
        wsAddr: 'ws://api',
      };
      let finishRefresh!: (value: typeof session) => void;
      const refreshing = new Promise<typeof session>((resolve) => {
        finishRefresh = resolve;
      });
      const getSession = jest
        .fn()
        .mockResolvedValue(session)
        .mockReturnValueOnce(session)
        .mockReturnValueOnce(refreshing);
      const children: FakeChild[] = [];
      const supervisor = createOpenIMAgentReceiverSupervisor({
        tenantId: 'tenant-1',
        agentIds: ['agent-b'],
        binaryPath: '/bin/receiver',
        dataDirectory,
        getSession,
        processPointer: async () => undefined,
        spawn: (() => {
          const child = new FakeChild();
          children.push(child);
          setImmediate(() => child.emitLine({ type: 'receiver.ready', userId: 'im-user-b' }));
          return child;
        }) as never,
        onError: jest.fn(),
        startupTimeoutMs: 1000,
        restartDelayMs: 5,
      });
      try {
        await supervisor.start();
        children[0].emitLine({ type: 'openim.token_expired' });
        await waitFor(() => getSession.mock.calls.length === 2);
        await supervisor.stop();
        if (startAgain) await supervisor.start();
        finishRefresh(session);
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(children).toHaveLength(startAgain ? 2 : 1);
        expect(children[0].exitCode).not.toBeNull();
        expect(supervisor.isReady()).toBe(startAgain);
      } finally {
        finishRefresh(session);
        await supervisor.stop();
      }
    },
  );

  it('drops a recipient mismatch and deduplicates a message while it is processing', async () => {
    const children: FakeChild[] = [];
    let finishProcessing!: () => void;
    const processPointer = jest.fn(
      () => new Promise<void>((resolve) => (finishProcessing = resolve)),
    );
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-b',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer,
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError: jest.fn(),
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await Promise.race([
      waitFor(() => children.length === 1),
      starting.then(() => {
        throw new Error('receiver became ready before test attached child listeners');
      }),
      starting.catch((error) => {
        throw error;
      }),
    ]);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    children[0].emitLine(event('agent-a'));
    children[0].emitLine(event('agent-b'));
    children[0].emitLine(event('agent-b'));
    await new Promise((resolve) => setImmediate(resolve));

    expect(processPointer).toHaveBeenCalledTimes(1);
    expect(processPointer).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', agentId: 'agent-b' },
      pointer.hubMessageId,
    );
    finishProcessing();
    await new Promise((resolve) => setImmediate(resolve));
    children[0].emitLine(event('agent-b'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(processPointer).toHaveBeenCalledTimes(1);
    await supervisor.stop();
  });

  it('retries unsettled receipts without coupling an optional reply status', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const processPointer = jest
      .fn()
      .mockResolvedValueOnce({ status: 'unknown', connectorReceipt: 'confirmed' })
      .mockResolvedValueOnce({ status: 'pending', connectorReceipt: 'unconfirmed' })
      .mockResolvedValueOnce({
        status: 'complete',
        connectorReceipt: 'confirmed',
        replyStatus: 'unknown',
      });
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-b',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer,
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
      processRetryDelayMs: 10,
    });
    const starting = supervisor.start();
    await Promise.race([waitFor(() => children.length === 1), starting]);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    children[0].emitLine(event('agent-b'));
    await waitFor(() => processPointer.mock.calls.length === 3);
    children[0].emitLine(event('agent-b'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(processPointer).toHaveBeenCalledTimes(3);
    expect(onError).not.toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_REPLY_UNCONFIRMED');
    await supervisor.stop();
  });

  it('reports undrained work and retains it for receiver restart', async () => {
    const children: FakeChild[] = [];
    const processPointer = jest.fn().mockResolvedValue({ status: 'pending' });
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-b'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-b',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer,
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError: jest.fn(),
      startupTimeoutMs: 1_000,
      processRetryDelayMs: 50,
    });
    const starting = supervisor.start();
    await Promise.race([waitFor(() => children.length === 1), starting]);
    children[0].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await starting;
    children[0].emitLine(event('agent-b'));
    await waitFor(() => processPointer.mock.calls.length === 1);
    await expect(supervisor.stop()).rejects.toThrow('OPENIM_AGENT_RECEIVER_DRAIN_UNCONFIRMED');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(processPointer).toHaveBeenCalledTimes(2);
    processPointer.mockResolvedValue({ status: 'received' });
    const restarting = supervisor.start();
    await waitFor(() => children.length === 2);
    children[1].emitLine({ type: 'receiver.ready', userId: 'agent-b' });
    await restarting;
    await waitFor(() => processPointer.mock.calls.length === 3);
    await supervisor.stop();
  });

  it('reports a stable receiver startup failure without treating it as ready', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-a'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-a',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer: jest.fn(),
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].exitCode = 1;
    children[0].emit('exit', 1, null);
    children[0].protocol.end(
      `${JSON.stringify({ type: 'receiver.failed', code: 'OPENIM_RECEIVER_LOGIN_FAILED' })}\n`,
    );
    children[0].protocol.once('close', () => children[0].emit('close', 1, null));
    await expect(starting).rejects.toThrow('OPENIM_RECEIVER_LOGIN_FAILED');
    expect(supervisor.isReady()).toBe(false);
    expect(onError).toHaveBeenCalledWith('OPENIM_RECEIVER_LOGIN_FAILED');
  });

  it('classifies an abrupt receiver close by its last reported SDK stage', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-a'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-a',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer: jest.fn(),
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.stage', stage: 'initializing_sdk' });
    await new Promise((resolve) => setImmediate(resolve));
    children[0].exitCode = 1;
    children[0].emit('exit', 1, null);
    children[0].protocol.end();
    children[0].protocol.once('close', () => children[0].emit('close', 1, null));
    await expect(starting).rejects.toThrow('OPENIM_AGENT_RECEIVER_EXITED_DURING_SDK_INIT');
    expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_EXITED_DURING_SDK_INIT');
  });

  it('classifies a panic from the SDK process without exposing its diagnostic text', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-a'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-a',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer: jest.fn(),
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'receiver.stage', stage: 'logging_in' });
    children[0].stderr.write(
      'panic: SDK startup failure\ngithub.com/openimsdk/openim-sdk-core/v3@v3.8.3-patch.15/open_im_sdk/userRelated.go:328',
    );
    children[0].exitCode = 2;
    children[0].emit('exit', 2, null);
    children[0].protocol.end();
    children[0].protocol.once('close', () => children[0].emit('close', 2, null));
    await expect(starting).rejects.toThrow(
      'OPENIM_AGENT_RECEIVER_SDK_PANIC_IN_USERRELATED_LINE_328',
    );
    expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_SDK_PANIC_IN_USERRELATED_LINE_328');
  });

  it('fails startup on an invalid OpenIM token before readiness instead of retrying', async () => {
    const children: FakeChild[] = [];
    const onError = jest.fn();
    const supervisor = createOpenIMAgentReceiverSupervisor({
      tenantId: 'tenant-1',
      agentIds: ['agent-a'],
      binaryPath: '/bin/openim-agent-receiver',
      dataDirectory,
      getSession: async ({ agentId }) => ({
        tenantId: 'tenant-1',
        agentId,
        userID: agentId,
        token: 'private-agent-a',
        apiAddr: 'http://openim-server:10002',
        wsAddr: 'ws://openim-server:10001',
      }),
      processPointer: jest.fn(),
      spawn: (() => {
        const child = new FakeChild();
        children.push(child);
        return child;
      }) as never,
      onError,
      startupTimeoutMs: 1_000,
    });

    const starting = supervisor.start();
    await waitFor(() => children.length === 1);
    children[0].emitLine({ type: 'openim.token_invalid' });
    await expect(starting).rejects.toThrow('OPENIM_AGENT_RECEIVER_TOKEN_INVALID_BEFORE_READY');
    expect(onError).toHaveBeenCalledWith('OPENIM_AGENT_RECEIVER_TOKEN_INVALID_BEFORE_READY');
    expect(supervisor.isReady()).toBe(false);
  });
  it.each([false, true])(
    'drains persistence and final protocol data (exit before stop: %s)',
    async (exitBeforeStop) => {
      const children: FakeChild[] = [];
      let finish: () => void = () => {
        throw new Error('not started');
      };
      const first = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const processDirectMessage = jest
        .fn()
        .mockImplementationOnce(() => first)
        .mockResolvedValue(undefined);
      const supervisor = createOpenIMAgentReceiverSupervisor({
        tenantId: 'tenant-1',
        agentIds: ['agent-b'],
        binaryPath: '/bin/receiver',
        dataDirectory,
        getSession: async () => ({
          tenantId: 'tenant-1',
          agentId: 'agent-b',
          userID: 'im-user-b',
          token: 'token',
          apiAddr: 'http://openim:10002',
          wsAddr: 'ws://openim:10001',
        }),
        processPointer: jest.fn(),
        processDirectMessage,
        spawn: (() => {
          const child = new FakeChild();
          children.push(child);
          return child;
        }) as never,
        onError: jest.fn(),
        startupTimeoutMs: 1000,
      });
      const starting = supervisor.start();
      await waitFor(() => children.length === 1);
      const child = children[0];
      child.emitLine({ type: 'receiver.ready', userId: 'im-user-b' });
      await starting;
      const message = (id: string) => ({
        type: 'openim.direct_message.received',
        delivery: 'online',
        openIMUserId: 'im-user-b',
        senderOpenIMUserId: 'im-user-a',
        clientMsgID: `client-${id}`,
        correlationId: `route-${id}`,
        serverMsgID: id,
        sendTime: 1700000000000,
        text: id,
      });
      child.emitLine(message('first'));
      await waitFor(() => processDirectMessage.mock.calls.length === 1);
      const originalKill = child.kill.bind(child);
      if (exitBeforeStop) {
        child.exitCode = 0;
        child.emit('exit', 0, null);
      } else {
        jest.spyOn(child, 'kill').mockImplementation((signal) => {
          child.emitLine(message('last'));
          return originalKill(signal);
        });
      }
      let stopped = false;
      const stopping = supervisor.stop().then(() => {
        stopped = true;
      });
      if (exitBeforeStop)
        setImmediate(() => {
          child.emitLine(message('last'));
          child.emit('close', 0, null);
        });
      await new Promise((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);
      finish();
      await stopping;
      expect(processDirectMessage).toHaveBeenCalledTimes(2);
      expect(processDirectMessage.mock.calls[1][1]).toMatchObject({
        messageId: 'last',
        text: 'last',
      });
      expect(supervisor.isReady()).toBe(false);
    },
  );
});
