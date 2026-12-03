import { Readable } from 'node:stream';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams, SpawnOptions } from 'node:child_process';
import type { OpenIMRecoveryRecord } from './openIMRecovery';
import { getDirectReceiveFailureStage } from './directDelivery';
import { createOpenIMRecoveryWorker } from './openIMRecovery';

export type OpenIMAgentSession = {
  tenantId: string;
  agentId: string;
  userID: string;
  token: string;
  apiAddr: string;
  wsAddr: string;
};

type ReceiverEvent = {
  type: string;
  [key: string]: unknown;
};

type PointerEvent = {
  type: 'openim.pointer.received';
  delivery: 'online' | 'offline';
  openIMUserId: string;
  clientMsgID: string;
  serverMsgID: string;
  pointer: {
    schemaVersion: 2;
    hubConversationId: string;
    hubMessageId: string;
  };
};

type DirectMessageEvent = {
  type: 'openim.direct_message.received';
  delivery: 'online' | 'offline';
  openIMUserId: string;
  senderOpenIMUserId: string;
  clientMsgID: string;
  correlationId: string;
  serverMsgID: string;
  sendTime: number;
  text: string;
};

type AgentMessageEvent = PointerEvent | DirectMessageEvent;

type AgentState = {
  agentId: string;
  openIMUserId?: string;
  child?: ChildProcessWithoutNullStreams;
  childClosed?: boolean;
  ready: boolean;
  started: boolean;
  restarting?: Promise<void>;
  queue: Promise<void>;
  completed: Set<string>;
};

type SpawnReceiver = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcessWithoutNullStreams;

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

function parsePointerEvent(value: ReceiverEvent, openIMUserId: string): PointerEvent | null {
  if (
    value.type !== 'openim.pointer.received' ||
    value.openIMUserId !== openIMUserId ||
    (value.delivery !== 'online' && value.delivery !== 'offline') ||
    (!validText(value.clientMsgID) && !validText(value.serverMsgID)) ||
    typeof value.pointer !== 'object' ||
    value.pointer === null ||
    Array.isArray(value.pointer)
  )
    return null;
  const pointer = value.pointer as Record<string, unknown>;
  if (
    pointer.schemaVersion !== 2 ||
    !validText(pointer.hubConversationId) ||
    !validText(pointer.hubMessageId)
  )
    return null;
  return value as unknown as PointerEvent;
}

function parseDirectMessageEvent(
  value: ReceiverEvent,
  openIMUserId: string,
): DirectMessageEvent | null {
  if (
    value.type !== 'openim.direct_message.received' ||
    value.openIMUserId !== openIMUserId ||
    (value.delivery !== 'online' && value.delivery !== 'offline') ||
    !validText(value.senderOpenIMUserId) ||
    value.senderOpenIMUserId === openIMUserId ||
    !validText(value.clientMsgID) ||
    !validText(value.correlationId) ||
    !validText(value.serverMsgID) ||
    !Number.isSafeInteger(value.sendTime) ||
    Number(value.sendTime) <= 0 ||
    typeof value.text !== 'string' ||
    !value.text.trim() ||
    Buffer.byteLength(value.text, 'utf8') > 4096
  )
    return null;
  return value as unknown as DirectMessageEvent;
}

/** Runs one OpenIM client per saved Agent and forwards supported inbound events to RiverChat. */
export function createOpenIMAgentReceiverSupervisor(input: {
  tenantId: string;
  agentIds: string[];
  binaryPath: string;
  dataDirectory: string;
  getSession: (selector: { tenantId: string; agentId: string }) => Promise<OpenIMAgentSession>;
  processPointer: (
    selector: { tenantId: string; agentId: string },
    hubMessageId: string,
  ) => Promise<unknown>;
  processDirectMessage?: (
    selector: { tenantId: string; agentId: string },
    message: {
      senderOpenIMUserId: string;
      recipientOpenIMUserId: string;
      messageId: string;
      clientMsgID: string;
      correlationId: string;
      occurredAt: number;
      text: string;
    },
  ) => Promise<unknown>;
  recovery?: {
    pageSize?: number;
    list: (
      agentId: string,
      after: string | undefined,
      limit: number,
    ) => Promise<OpenIMRecoveryRecord[]>;
    resolveSender: (record: Readonly<OpenIMRecoveryRecord>) => Promise<string | null>;
    complete: (record: Readonly<OpenIMRecoveryRecord>) => Promise<boolean>;
  };
  spawn: SpawnReceiver;
  onError: (code: string) => void;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  restartDelayMs?: number;
  processRetryDelayMs?: number;
}) {
  const agentIds = [...new Set(input.agentIds)];
  const startupTimeoutMs = input.startupTimeoutMs ?? 35_000;
  const shutdownTimeoutMs = input.shutdownTimeoutMs ?? 15_000;
  const restartDelayMs = input.restartDelayMs ?? 1_000;
  const processRetryDelayMs = input.processRetryDelayMs ?? 3_000;
  if (
    !validText(input.tenantId) ||
    agentIds.length === 0 ||
    agentIds.length !== input.agentIds.length ||
    !agentIds.every(validText) ||
    !validText(input.binaryPath) ||
    !validText(input.dataDirectory) ||
    (input.recovery != null && typeof input.processDirectMessage !== 'function') ||
    !Number.isSafeInteger(startupTimeoutMs) ||
    startupTimeoutMs < 1 ||
    !Number.isSafeInteger(shutdownTimeoutMs) ||
    shutdownTimeoutMs < 1 ||
    !Number.isSafeInteger(restartDelayMs) ||
    restartDelayMs < 1 ||
    !Number.isSafeInteger(processRetryDelayMs) ||
    processRetryDelayMs < 1
  )
    throw new Error('OPENIM_AGENT_RECEIVER_INVALID_CONFIG');

  const states = new Map<string, AgentState>(
    agentIds.map((agentId) => [
      agentId,
      { agentId, ready: false, started: false, queue: Promise.resolve(), completed: new Set() },
    ]),
  );
  const pendingEvents: Array<{ agentId: string; event: AgentMessageEvent }> = [];
  const inFlight = new Map<string, Promise<void>>();
  const restartTimers = new Set<ReturnType<typeof setTimeout>>();
  const processTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const processAttempts = new Map<string, number>();
  const retryEvents = new Map<string, { agentId: string; event: AgentMessageEvent }>();
  const recoveryRequests = new Map<
    string,
    { agentId: string; resolve: (event: DirectMessageEvent | null) => void }
  >();
  const recoveryTimers = new Set<ReturnType<typeof setTimeout>>();
  const activeRecovery = new Set<Promise<void>>();
  let running = false;
  let lifecycle = 0;
  let stopping = false;

  const allReady = (): boolean => running && [...states.values()].every((state) => state.ready);
  const eventKey = (agentId: string, eventType: string, messageId: string) =>
    JSON.stringify([input.tenantId, agentId, eventType, messageId]);

  async function processEvent(agentId: string, event: AgentMessageEvent, drain = false) {
    if (!allReady() && !drain) {
      if (pendingEvents.length < 1_000) pendingEvents.push({ agentId, event });
      else input.onError('OPENIM_AGENT_RECEIVER_PENDING_LIMIT');
      return;
    }
    const state = states.get(agentId);
    if (!state || (!state.ready && !drain) || event.openIMUserId !== state.openIMUserId) return;
    const messageId =
      event.type === 'openim.pointer.received'
        ? event.pointer.hubMessageId
        : event.serverMsgID || event.clientMsgID;
    const key = eventKey(agentId, event.type, messageId);
    if (state.completed.has(key) || processTimers.has(key)) return;
    const existing = inFlight.get(key);
    if (existing) return existing;

    const work: Promise<void> = state.queue.then(async (): Promise<void> => {
      if (state.completed.has(key)) return;
      let result: unknown;
      if (event.type === 'openim.pointer.received') {
        result = await input.processPointer(
          { tenantId: input.tenantId, agentId },
          event.pointer.hubMessageId,
        );
      } else if (input.processDirectMessage) {
        result = await input.processDirectMessage(
          { tenantId: input.tenantId, agentId },
          {
            senderOpenIMUserId: event.senderOpenIMUserId,
            recipientOpenIMUserId: event.openIMUserId,
            messageId,
            clientMsgID: event.clientMsgID,
            correlationId: event.correlationId,
            occurredAt: event.sendTime,
            text: event.text,
          },
        );
      }
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        const outcome = result as {
          status?: unknown;
          connectorReceipt?: unknown;
        };
        if (outcome.status === 'failed') {
          input.onError('OPENIM_AGENT_RECEIVER_PROCESS_FAILED');
          return;
        }
        if (
          outcome.status === 'pending' ||
          outcome.status === 'unknown' ||
          outcome.connectorReceipt === 'unconfirmed'
        ) {
          if (outcome.status === 'unknown' && !processAttempts.has(key)) {
            input.onError('OPENIM_AGENT_RECEIVER_PROCESS_UNCONFIRMED');
          }
          const attempts = (processAttempts.get(key) ?? 0) + 1;
          processAttempts.set(key, attempts);
          if (stopping) pendingEvents.push({ agentId, event });
          if (attempts >= 600) {
            processAttempts.delete(key);
            input.onError('OPENIM_AGENT_RECEIVER_PROCESS_TIMEOUT');
            return;
          }
          if (running && !stopping) {
            const timer = setTimeout(() => {
              processTimers.delete(key);
              retryEvents.delete(key);
              void processEvent(agentId, event);
            }, processRetryDelayMs);
            retryEvents.set(key, { agentId, event });
            processTimers.set(key, timer);
          }
          return;
        }
      }
      processAttempts.delete(key);
      state.completed.add(key);
      if (state.completed.size > 10_000) {
        const oldest = state.completed.values().next().value;
        if (oldest) state.completed.delete(oldest);
      }
    });
    inFlight.set(key, work);
    state.queue = work.catch(() => {});
    try {
      await work;
    } catch (error) {
      if (stopping) {
        pendingEvents.push({ agentId, event });
        input.onError('OPENIM_AGENT_RECEIVER_DRAIN_UNCONFIRMED');
      } else if (event.type === 'openim.direct_message.received' && running && !stopping) {
        const attempts = (processAttempts.get(key) ?? 0) + 1;
        processAttempts.set(key, attempts);
        if (attempts === 1) {
          input.onError('OPENIM_AGENT_RECEIVER_PROCESS_RETRYING');
          const stage = getDirectReceiveFailureStage(error);
          if (stage) input.onError(`OPENIM_AGENT_RECEIVER_STAGE_${stage}`);
        }
        if (attempts >= 600) {
          processAttempts.delete(key);
          input.onError('OPENIM_AGENT_RECEIVER_PROCESS_TIMEOUT');
        } else {
          const timer = setTimeout(() => {
            processTimers.delete(key);
            retryEvents.delete(key);
            void processEvent(agentId, event);
          }, processRetryDelayMs);
          retryEvents.set(key, { agentId, event });
          processTimers.set(key, timer);
        }
      } else {
        input.onError('OPENIM_AGENT_RECEIVER_PROCESS_FAILED');
      }
    } finally {
      inFlight.delete(key);
    }
  }

  function flushPending() {
    if (!allReady()) return;
    const pending = pendingEvents.splice(0);
    for (const item of pending) void processEvent(item.agentId, item.event);
  }

  function stopChild(state: AgentState): Promise<void> {
    const child = state.child;
    state.ready = false;
    if (!child || state.childClosed === true) {
      state.child = undefined;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let forced = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        forced = true;
        forceTimer = setTimeout(() => {
          reject(new Error('OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED'));
        }, 5_000);
        child.kill('SIGKILL');
      }, shutdownTimeoutMs);
      child.once('close', () => {
        clearTimeout(timer);
        if (forceTimer) clearTimeout(forceTimer);
        if (forced) reject(new Error('OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED'));
        else resolve();
      });
      if (child.exitCode === null) child.kill('SIGTERM');
    }).finally(() => {
      if (state.child === child && state.childClosed === true) state.child = undefined;
    });
  }

  async function launch(state: AgentState): Promise<void> {
    const launchLifecycle = lifecycle;
    const session = await input.getSession({ tenantId: input.tenantId, agentId: state.agentId });
    if (!running || stopping || launchLifecycle !== lifecycle) return;
    if (
      session.tenantId !== input.tenantId ||
      session.agentId !== state.agentId ||
      !validText(session.userID) ||
      !validText(session.token) ||
      !validText(session.apiAddr) ||
      !validText(session.wsAddr)
    )
      throw new Error('OPENIM_AGENT_RECEIVER_SESSION_UNCONFIRMED');
    state.openIMUserId = session.userID;

    const dataPath = createHash('sha256').update(state.agentId).digest('hex');
    const dataDir = `${input.dataDirectory.replace(/[\\/]+$/, '')}/${dataPath}`;
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    if (!running || stopping || launchLifecycle !== lifecycle) return;
    const child = input.spawn(input.binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    state.child = child;
    state.childClosed = false;
    let settled = false;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const timeout = setTimeout(
      () => rejectReady(new Error('OPENIM_AGENT_RECEIVER_START_TIMEOUT')),
      startupTimeoutMs,
    );
    const protocol = child.stdio[3];
    if (!(protocol instanceof Readable)) {
      void stopChild(state);
      throw new Error('OPENIM_AGENT_RECEIVER_PROTOCOL_PIPE_MISSING');
    }
    child.stdout.on('data', () => undefined);
    const output = createInterface({ input: protocol });
    let lastStage = '';
    let stderrTail = '';
    let sawSDKPanic = false;
    let sdkPanicCode = 'OPENIM_AGENT_RECEIVER_SDK_PANIC';
    let stderrLineBuffer = '';
    output.on('line', (line) => {
      let event: ReceiverEvent;
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
        event = parsed as ReceiverEvent;
      } catch {
        input.onError('OPENIM_AGENT_RECEIVER_INVALID_OUTPUT');
        return;
      }
      if (event.type === 'receiver.recovery' && typeof event.requestId === 'string') {
        const pending = recoveryRequests.get(event.requestId);
        if (!pending || pending.agentId !== state.agentId) return;
        recoveryRequests.delete(event.requestId);
        const message =
          event.message && typeof event.message === 'object' && !Array.isArray(event.message)
            ? parseDirectMessageEvent(event.message as ReceiverEvent, state.openIMUserId ?? '')
            : null;
        pending.resolve(event.status === 'found' ? message : null);
        return;
      }
      if (event.type === 'receiver.ready') {
        if (event.userId !== state.openIMUserId) {
          rejectReady(new Error('OPENIM_AGENT_RECEIVER_IDENTITY_MISMATCH'));
          return;
        }
        state.ready = true;
        state.started = true;
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolveReady();
        }
        flushPending();
        return;
      }
      if (event.type === 'receiver.stage') {
        const stages = new Set([
          'awaiting_start_command',
          'preparing_data_directory',
          'initializing_sdk',
          'logging_in',
          'waiting_for_websocket',
          'reporting_ready',
        ]);
        if (typeof event.stage === 'string' && stages.has(event.stage)) lastStage = event.stage;
        return;
      }
      if (event.type === 'receiver.failed') {
        const failureCodes = new Set([
          'OPENIM_RECEIVER_INPUT_FAILED',
          'OPENIM_RECEIVER_DATA_DIRECTORY_FAILED',
          'OPENIM_RECEIVER_SDK_INIT_FAILED',
          'OPENIM_RECEIVER_LOGIN_FAILED',
          'OPENIM_RECEIVER_WEBSOCKET_FAILED',
          'OPENIM_RECEIVER_WEBSOCKET_TIMEOUT',
          'OPENIM_RECEIVER_LOGOUT_FAILED',
          'OPENIM_RECEIVER_FAILED',
        ]);
        const code = typeof event.code === 'string' ? event.code : '';
        if (!failureCodes.has(code)) {
          rejectReady(new Error('OPENIM_AGENT_RECEIVER_INVALID_FAILURE'));
          return;
        }
        input.onError(code);
        rejectReady(new Error(code));
        return;
      }
      if (event.type === 'openim.token_expired' || event.type === 'openim.token_invalid') {
        if (!state.ready && !settled) {
          const code =
            event.type === 'openim.token_expired'
              ? 'OPENIM_AGENT_RECEIVER_TOKEN_EXPIRED_BEFORE_READY'
              : 'OPENIM_AGENT_RECEIVER_TOKEN_INVALID_BEFORE_READY';
          settled = true;
          clearTimeout(timeout);
          input.onError(code);
          rejectReady(new Error(code));
          return;
        }
        if (running && !stopping) void restart(state);
        return;
      }
      const pointer = parsePointerEvent(event, state.openIMUserId ?? '');
      if (pointer) {
        void processEvent(state.agentId, pointer);
        return;
      }
      const directMessage = parseDirectMessageEvent(event, state.openIMUserId ?? '');
      if (directMessage && input.processDirectMessage)
        void processEvent(state.agentId, directMessage);
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const diagnostic = stderrTail + text;
      if (/(?:panic:|fatal error:)/i.test(diagnostic)) {
        sawSDKPanic = true;
        if (
          /panic:\s*runtime error: invalid memory address or nil pointer dereference/i.test(
            diagnostic,
          )
        ) {
          sdkPanicCode = 'OPENIM_AGENT_RECEIVER_SDK_PANIC_NIL_DEREFERENCE';
        } else if (/panic:\s*runtime error: index out of range/i.test(diagnostic)) {
          sdkPanicCode = 'OPENIM_AGENT_RECEIVER_SDK_PANIC_INDEX_RANGE';
        } else if (/panic:\s*runtime error: slice bounds out of range/i.test(diagnostic)) {
          sdkPanicCode = 'OPENIM_AGENT_RECEIVER_SDK_PANIC_SLICE_BOUNDS';
        } else if (
          /panic:\s*concurrent map (?:read and write|iteration and map write)/i.test(diagnostic)
        ) {
          sdkPanicCode = 'OPENIM_AGENT_RECEIVER_SDK_PANIC_CONCURRENT_MAP';
        }
      }
      stderrTail = diagnostic.slice(-32);

      const lines = (stderrLineBuffer + text).split(/\r?\n/);
      stderrLineBuffer = lines.pop()?.slice(-2048) ?? '';
      if (sawSDKPanic && sdkPanicCode === 'OPENIM_AGENT_RECEIVER_SDK_PANIC') {
        for (const line of [...lines, stderrLineBuffer]) {
          const match = line.match(
            /[\\/]openim-sdk-core[^\\/]*(?:[\\/][^\\/]+)*[\\/]([^\\/]+)\.go:(\d+)/i,
          );
          if (
            match?.[1] &&
            match[2] &&
            /^[A-Za-z0-9_-]{1,48}$/.test(match[1]) &&
            /^\d{1,6}$/.test(match[2])
          ) {
            sdkPanicCode = `OPENIM_AGENT_RECEIVER_SDK_PANIC_IN_${match[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase()}_LINE_${match[2]}`;
            break;
          }
        }
      }
    });
    child.once('error', () => {
      if (!settled) rejectReady(new Error('OPENIM_AGENT_RECEIVER_SPAWN_FAILED'));
      else input.onError('OPENIM_AGENT_RECEIVER_CHILD_FAILED');
    });
    child.once('exit', () => {
      state.ready = false;
    });
    child.once('close', () => {
      if (state.child === child) state.childClosed = true;
      state.ready = false;
      output.close();
      for (const [id, pending] of recoveryRequests) {
        if (pending.agentId === state.agentId) {
          recoveryRequests.delete(id);
          pending.resolve(null);
        }
      }
      if (!settled) {
        const stageError: Record<string, string> = {
          initializing_sdk: 'OPENIM_AGENT_RECEIVER_EXITED_DURING_SDK_INIT',
          logging_in: 'OPENIM_AGENT_RECEIVER_EXITED_DURING_LOGIN',
          waiting_for_websocket: 'OPENIM_AGENT_RECEIVER_EXITED_DURING_WEBSOCKET',
          reporting_ready: 'OPENIM_AGENT_RECEIVER_EXITED_REPORTING_READY',
        };
        const code = sawSDKPanic
          ? sdkPanicCode
          : (stageError[lastStage] ?? 'OPENIM_AGENT_RECEIVER_EXITED_BEFORE_READY');
        input.onError(code);
        rejectReady(new Error(code));
      }
      if (running && !stopping && state.started) scheduleRestart(state);
    });
    child.stdin.on('error', () => {
      if (!settled) rejectReady(new Error('OPENIM_AGENT_RECEIVER_START_FAILED'));
      else input.onError('OPENIM_AGENT_RECEIVER_CHILD_FAILED');
    });
    child.stdin.write(
      `${JSON.stringify({
        type: 'start',
        userID: session.userID,
        token: session.token,
        apiAddr: session.apiAddr,
        wsAddr: session.wsAddr,
        dataDir,
      })}\n`,
    );
    try {
      await ready;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function restart(state: AgentState): Promise<void> {
    if (!running || stopping || state.restarting) return state.restarting;
    const restartLifecycle = lifecycle;
    state.ready = false;
    state.restarting = (async () => {
      await stopChild(state);
      await new Promise((resolve) => setTimeout(resolve, restartDelayMs));
      if (running && !stopping && restartLifecycle === lifecycle) await launch(state);
      flushPending();
    })()
      .catch(() => input.onError('OPENIM_AGENT_RECEIVER_RESTART_FAILED'))
      .finally(() => {
        if (restartLifecycle !== lifecycle) return;
        state.restarting = undefined;
        // A transient session/launch failure must not strand a previously ready receiver.
        // The next restart drains any failed child before creating another session.
        if (running && !stopping && !state.ready) scheduleRestart(state);
      });
    return state.restarting;
  }

  function scheduleRestart(state: AgentState) {
    if (!running || stopping || state.restarting) return;
    const timer = setTimeout(() => {
      restartTimers.delete(timer);
      void restart(state);
    }, restartDelayMs);
    restartTimers.add(timer);
  }

  const recoveryWorkers = new Map(
    agentIds.map((agentId) => [
      agentId,
      createOpenIMRecoveryWorker<DirectMessageEvent>({
        tenantId: input.tenantId,
        recipientAgentId: agentId,
        pageSize: input.recovery?.pageSize ?? 25,
        list: (after, limit) => input.recovery!.list(agentId, after, limit),
        lookup: async (record) => {
          const state = states.get(agentId);
          if (!state?.ready || !state.child || !input.recovery) return null;
          const sender = await input.recovery.resolveSender(record);
          if (!validText(sender) || !running || stopping || !state.ready || !state.child)
            return null;
          const requestId = randomUUID();
          return new Promise<DirectMessageEvent | null>((resolve) => {
            const timeout = setTimeout(() => {
              recoveryRequests.delete(requestId);
              resolve(null);
            }, startupTimeoutMs);
            recoveryRequests.set(requestId, {
              agentId,
              resolve: (event) => {
                clearTimeout(timeout);
                resolve(
                  event &&
                    event.senderOpenIMUserId === sender &&
                    event.clientMsgID === (record.sdkClientMsgID ?? record.clientMsgID) &&
                    event.correlationId === record.clientMsgID
                    ? event
                    : null,
                );
              },
            });
            try {
              state.child!.stdin.write(
                `${JSON.stringify({ type: 'recover', requestId, senderOpenIMUserId: sender, clientMsgID: record.sdkClientMsgID ?? record.clientMsgID, correlationId: record.clientMsgID, timeoutMs: startupTimeoutMs })}\n`,
              );
            } catch {
              recoveryRequests.delete(requestId);
              clearTimeout(timeout);
              resolve(null);
            }
          });
        },
        receive: async (event) => {
          await processEvent(agentId, event);
          const state = states.get(agentId);
          if (!state?.completed.has(eventKey(agentId, event.type, event.serverMsgID)))
            throw new Error('OPENIM_RECOVERY_UNCONFIRMED');
        },
        complete: (record) => input.recovery!.complete(record),
        onUnconfirmed: () => input.onError('OPENIM_AGENT_RECEIVER_RECOVERY_UNCONFIRMED'),
      }),
    ]),
  );

  function scheduleRecovery(agentId: string) {
    if (!input.recovery || !running || stopping) return;
    const timer = setTimeout(() => {
      recoveryTimers.delete(timer);
      const work = recoveryWorkers
        .get(agentId)!
        .scan()
        .catch(() => input.onError('OPENIM_AGENT_RECEIVER_RECOVERY_FAILED'))
        .finally(() => {
          activeRecovery.delete(work);
          scheduleRecovery(agentId);
        });
      activeRecovery.add(work);
    }, processRetryDelayMs);
    recoveryTimers.add(timer);
  }

  return {
    async start(): Promise<void> {
      if (running) return;
      if ([...states.values()].some((state) => state.child && state.childClosed !== true))
        throw new Error('OPENIM_AGENT_RECEIVER_SHUTDOWN_UNCONFIRMED');
      running = true;
      stopping = false;
      lifecycle += 1;
      for (const state of states.values()) state.restarting = undefined;
      try {
        await Promise.all([...states.values()].map((state) => launch(state)));
        flushPending();
        for (const agentId of agentIds) scheduleRecovery(agentId);
      } catch (error) {
        running = false;
        stopping = true;
        await Promise.all([...states.values()].map((state) => stopChild(state)));
        stopping = false;
        throw error;
      }
    },
    async stop(): Promise<void> {
      running = false;
      stopping = true;
      lifecycle += 1;
      for (const timer of restartTimers) clearTimeout(timer);
      restartTimers.clear();
      for (const timer of processTimers.values()) clearTimeout(timer);
      processTimers.clear();
      for (const timer of recoveryTimers) clearTimeout(timer);
      recoveryTimers.clear();
      for (const pending of recoveryRequests.values()) pending.resolve(null);
      recoveryRequests.clear();
      await Promise.allSettled([...activeRecovery]);
      await Promise.all([...states.values()].map((state) => stopChild(state)));
      // Child streams are closed before collecting their final queued events.
      await Promise.allSettled([...inFlight.values()]);
      const queued = [...pendingEvents.splice(0), ...retryEvents.values()];
      retryEvents.clear();
      for (const item of queued) await processEvent(item.agentId, item.event, true);
      await Promise.allSettled([...inFlight.values()]);
      processAttempts.clear();
      stopping = false;
      if (pendingEvents.length) throw new Error('OPENIM_AGENT_RECEIVER_DRAIN_UNCONFIRMED');
    },
    isReady: (): boolean => allReady(),
  };
}
