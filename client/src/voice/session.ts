import type { VoiceFailurePhase } from './diagnostics';
import type { VoiceContext } from './binding';
import { createVoiceBinding } from './binding';

export type Admission = {
  sessionId: string;
  requestId: string;
  contextRef: string;
  expiresAt: number;
};
export type JoinGrant = { sessionId: string; contextRef: string; serverUrl: string; token: string };
export type VoiceSessionEvent = {
  event: string;
  timestamp: string;
  elapsed_ms: number;
  request_id?: string;
  voice_session_id?: string;
  duration_ms?: number;
  error_code?: string;
  failure_phase?: VoiceFailurePhase;
  failure_scope?: 'turn' | 'session' | 'unscoped';
  session_state?: 'off' | 'starting' | 'ready' | 'closing' | 'closed' | 'failed';
  notice_decision?:
    | 'ignored_cancel'
    | 'shown_keep_session'
    | 'shown_close_session'
    | 'shown_no_session'
    | 'suppressed_duplicate';
};
export type VoiceFailureMetadata = {
  scope: NonNullable<VoiceSessionEvent['failure_scope']>;
  sessionState: NonNullable<VoiceSessionEvent['session_state']>;
  noticeDecision?: NonNullable<VoiceSessionEvent['notice_decision']>;
  requestId?: string;
};
export type SessionPorts = {
  create: (context: VoiceContext, signal: AbortSignal, requestId: string) => Promise<Admission>;
  join: (sessionId: string, signal: AbortSignal) => Promise<JoinGrant>;
  close: (sessionId: string) => Promise<void>;
  connect: (grant: JoinGrant, context: VoiceContext, signal: AbortSignal) => Promise<void>;
  ready: (signal: AbortSignal) => Promise<void>;
  startMicrophone: (signal: AbortSignal) => Promise<void>;
  stopNative: () => Promise<void>;
  disposeMedia: () => Promise<void>;
  /** Start server reconciliation after media teardown starts instead of waiting for its receipt. */
  closeServerConcurrently?: boolean;
  flushDiagnostics?: (sessionId: string) => Promise<void>;
};

const cleanupStageCodes = new Set([
  'VOICE_JOURNAL_FLUSH_INCOMPLETE',
  'VOICE_JOURNAL_FLUSH_TIMEOUT',
  'VOICE_SERVER_CLEANUP_TIMEOUT',
  'VOICE_CLOSE_RESPONSE_INVALID',
  'VOICE_NATIVE_CLEANUP_TIMEOUT',
  'VOICE_MEDIA_CLEANUP_TIMEOUT',
]);
const cleanupStages = new Set([
  'native.stop',
  'media.dispose',
  'media.final_dispose',
  'journal.flush',
  'server.close',
]);

function withTimeout<T>(operation: () => Promise<T>, timeoutMs: number, code: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(code)), timeoutMs);
  });
  return Promise.race([Promise.resolve().then(operation), timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function createSerializedCleanup(operation: () => Promise<void>, timeoutMs: number, code: string) {
  let inFlight: Promise<void> | undefined;
  return () => {
    if (!inFlight) {
      const pending = Promise.resolve().then(operation);
      inFlight = pending;
      void pending.then(
        () => {
          if (inFlight === pending) inFlight = undefined;
        },
        () => {
          if (inFlight === pending) inFlight = undefined;
        },
      );
    }
    const pending = inFlight;
    return withTimeout(() => pending, timeoutMs, code);
  };
}

/** One explicit foreground session. connect must register the SDK before connecting the Room. */
export function createVoiceSession(
  context: VoiceContext,
  ports: SessionPorts,
  readyTimeoutMs: number,
  onEvent?: (entry: VoiceSessionEvent) => void,
  onStartFailure?: (error: unknown) => void,
) {
  if (!Number.isSafeInteger(readyTimeoutMs) || readyTimeoutMs < 1 || readyTimeoutMs > 30000)
    throw new Error('VOICE_READY_TIMEOUT_INVALID');
  let state: 'off' | 'starting' | 'ready' | 'closing' | 'closed' | 'failed' = 'off';
  let admission: Admission | undefined;
  let starting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let serverClosing: Promise<void> | undefined;
  let serverClosed = false;
  let mediaReleased = false;
  let resourcesReleased = false;
  const abort = new AbortController();
  const requestId = crypto.randomUUID();
  const sessionStarted = performance.now();
  const record = (
    event: string,
    fields: Partial<VoiceSessionEvent> = {},
    persist = true,
    includeSessionRequestId = true,
  ) => {
    const entry: VoiceSessionEvent = {
      event,
      timestamp: new Date().toISOString(),
      elapsed_ms: performance.now() - sessionStarted,
      ...(includeSessionRequestId ? { request_id: requestId } : {}),
      ...(admission ? { voice_session_id: admission.sessionId } : {}),
      ...fields,
    };
    console.info('[NaturalVoice] Session event', JSON.stringify(entry));
    if (admission && persist && !serverClosed) {
      try {
        onEvent?.(entry);
      } catch {
        console.warn('[NaturalVoice] Session journal callback failed', event);
      }
    }
  };
  const stage = async <T>(
    name: string,
    operation: () => Promise<T>,
    persist = true,
  ): Promise<T> => {
    const began = performance.now();
    record(`${name}.start`, {}, persist);
    try {
      const value = await operation();
      record(`${name}.complete`, { duration_ms: performance.now() - began }, persist);
      return value;
    } catch (error) {
      record(
        `${name}.failed`,
        {
          duration_ms: performance.now() - began,
          error_code:
            error instanceof Error &&
            (cleanupStages.has(name)
              ? cleanupStageCodes.has(error.message)
              : /^VOICE_[A-Z0-9_]{1,74}$/.test(error.message))
              ? error.message
              : 'VOICE_UNCLASSIFIED_ERROR',
        },
        persist,
      );
      throw error;
    }
  };
  const waitForStarting = (operation: Promise<void>) =>
    withTimeout(
      () =>
        operation.then(
          () => undefined,
          () => undefined,
        ),
      readyTimeoutMs,
      'VOICE_START_SETTLE_TIMEOUT',
    );
  const stopNative = createSerializedCleanup(
    () => ports.stopNative(),
    readyTimeoutMs,
    'VOICE_NATIVE_CLEANUP_TIMEOUT',
  );
  const disposeMedia = createSerializedCleanup(
    () => ports.disposeMedia(),
    readyTimeoutMs,
    'VOICE_MEDIA_CLEANUP_TIMEOUT',
  );
  const flushDiagnostics = createSerializedCleanup(
    async () => {
      if (admission && ports.flushDiagnostics) await ports.flushDiagnostics(admission.sessionId);
    },
    readyTimeoutMs,
    'VOICE_JOURNAL_FLUSH_TIMEOUT',
  );
  const closeServerOnce = () => {
    const sessionId = admission?.sessionId;
    if (!sessionId || serverClosed) return Promise.resolve();
    if (!serverClosing) {
      const operation = Promise.resolve().then(() => ports.close(sessionId));
      const tracked = operation.then(
        () => {
          serverClosed = true;
          if (serverClosing === tracked) serverClosing = undefined;
        },
        (error: unknown) => {
          if (serverClosing === tracked) serverClosing = undefined;
          throw error;
        },
      );
      serverClosing = tracked;
    }
    return withTimeout(() => serverClosing!, readyTimeoutMs, 'VOICE_SERVER_CLEANUP_TIMEOUT');
  };
  const binding = createVoiceBinding(context, async () => {
    mediaReleased = false;
    resourcesReleased = false;
    record('session.close_start');
    const nativeWork = stage('native.stop', stopNative);
    const mediaWork = ports.closeServerConcurrently
      ? Promise.allSettled([stage('media.dispose', disposeMedia)])
      : undefined;
    const earlyServerWork =
      ports.closeServerConcurrently && admission
        ? Promise.allSettled([stage('server.close', closeServerOnce, false)])
        : undefined;
    const [native] = await Promise.allSettled([nativeWork]);
    const [media] = mediaWork
      ? await mediaWork
      : await Promise.allSettled([stage('media.dispose', disposeMedia)]);
    // A late create/join/connect must settle before final cleanup and server close.
    const pendingStart = starting;
    const startup = pendingStart ? await Promise.allSettled([waitForStarting(pendingStart)]) : [];
    const finalMedia = await Promise.allSettled([stage('media.final_dispose', disposeMedia)]);
    mediaReleased = media.status === 'fulfilled' && finalMedia[0].status === 'fulfilled';
    const diagnostics = await Promise.allSettled([stage('journal.flush', flushDiagnostics, false)]);
    if (earlyServerWork) await earlyServerWork;
    const server = await Promise.allSettled([
      !admission || serverClosed
        ? Promise.resolve()
        : stage('server.close', closeServerOnce, false),
    ]);
    resourcesReleased =
      native.status === 'fulfilled' &&
      mediaReleased &&
      startup.every((result) => result.status === 'fulfilled') &&
      server[0].status === 'fulfilled';
    const failures = [native, media, ...startup, ...finalMedia, ...diagnostics, ...server].flatMap(
      (result) => (result.status === 'rejected' ? [result.reason] : []),
    );
    if (failures.length) {
      state = 'failed';
      record('session.close_failed', { error_code: 'VOICE_SESSION_CLEANUP_FAILED' }, false);
      throw new AggregateError(failures, 'VOICE_SESSION_CLEANUP_FAILED');
    }
    state = 'closed';
    record('session.close_complete', {}, false);
  });

  const assertStarting = () => {
    if (state !== 'starting') throw new Error('VOICE_SESSION_ENDED');
  };
  const close = () => {
    if (closing) return closing;
    state = 'closing';
    abort.abort(new Error('VOICE_SESSION_ENDED'));
    closing = binding.close().catch((error: unknown) => {
      closing = undefined;
      throw error;
    });
    return closing;
  };
  const start = () => {
    if (state !== 'off') return Promise.reject(new Error('VOICE_SESSION_ALREADY_STARTED'));
    state = 'starting';
    record('session.start');
    starting = (async () => {
      admission = await stage('admission.create', () =>
        ports.create(binding.context, abort.signal, requestId),
      );
      if (admission.requestId !== requestId) throw new Error('VOICE_ADMISSION_REQUEST_ID_MISMATCH');
      record('admission.bound');
      if (state !== 'starting') {
        await closeServerOnce();
        throw new Error('VOICE_SESSION_ENDED');
      }
      assertStarting();
      if (
        !admission.sessionId ||
        admission.contextRef !== context.conversationId ||
        !Number.isFinite(admission.expiresAt) ||
        admission.expiresAt <= Date.now()
      )
        throw new Error('VOICE_ADMISSION_INVALID');
      const grant = await stage('admission.join', () =>
        ports.join(admission!.sessionId, abort.signal),
      );
      assertStarting();
      if (grant.sessionId !== admission.sessionId || grant.contextRef !== context.conversationId)
        throw new Error('VOICE_JOIN_CONTEXT_MISMATCH');
      await stage('room.connect', () => ports.connect(grant, binding.context, abort.signal));
      assertStarting();
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          abort.signal.removeEventListener('abort', ended);
          if (error) reject(error);
          else resolve();
        };
        const ended = () => finish(new Error('VOICE_SESSION_ENDED'));
        const timer = setTimeout(() => finish(new Error('VOICE_READY_TIMEOUT')), readyTimeoutMs);
        abort.signal.addEventListener('abort', ended, { once: true });
        if (abort.signal.aborted) {
          ended();
          return;
        }
        Promise.resolve()
          .then(() => stage('room.ready', () => ports.ready(abort.signal)))
          .then(() => finish(), finish);
      });
      assertStarting();
      if (admission.expiresAt <= Date.now()) throw new Error('VOICE_ADMISSION_EXPIRED');
      await stage('microphone.start', () => ports.startMicrophone(abort.signal));
      assertStarting();
      state = 'ready';
      record('session.ready');
    })();
    // Cleanup is outside starting to avoid awaiting our own unresolved promise.
    return starting.catch(async (error: Error) => {
      const cancelled = error.message === 'VOICE_SESSION_ENDED' || closing || abort.signal.aborted;
      if (!cancelled) onStartFailure?.(error);
      if (!closing) {
        try {
          await close();
        } catch (cleanupError) {
          state = 'failed';
          throw new AggregateError([error, cleanupError], 'VOICE_START_CLEANUP_FAILED');
        }
        // Keep explicit cancellation distinguishable from an unexpected
        // admission/join/connect failure after automatic cleanup completes.
        if (!cancelled) state = 'failed';
      }
      throw error;
    });
  };
  const updateContext = (current: VoiceContext) =>
    binding.matches(current) ? Promise.resolve() : close();
  return {
    start,
    close,
    recordFailure: (
      phase: VoiceFailurePhase,
      errorCode: string,
      metadata: VoiceFailureMetadata,
    ) => {
      const safeCode = /^([A-Z][A-Z0-9_]{0,79})$/.test(errorCode)
        ? errorCode
        : 'VOICE_UNCLASSIFIED_ERROR';
      const requestId =
        metadata.requestId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          metadata.requestId,
        )
          ? metadata.requestId
          : undefined;
      record(
        `failure.${phase}`,
        {
          failure_phase: phase,
          error_code: safeCode,
          failure_scope: metadata.scope,
          session_state: metadata.sessionState,
          ...(metadata.noticeDecision ? { notice_decision: metadata.noticeDecision } : {}),
          ...(requestId ? { request_id: requestId } : {}),
        },
        true,
        metadata.scope !== 'turn' || requestId !== undefined,
      );
    },
    updateContext,
    getState: () => state,
    isMediaReleased: () => mediaReleased,
    isReleased: () => resourcesReleased,
  };
}
