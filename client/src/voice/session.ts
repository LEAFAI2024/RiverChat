import type { VoiceContext } from './binding';
import { createVoiceBinding } from './binding';

export type Admission = { sessionId: string; contextRef: string; expiresAt: number };
export type JoinGrant = { sessionId: string; contextRef: string; serverUrl: string; token: string };
export type SessionPorts = {
  create: (context: VoiceContext, signal: AbortSignal) => Promise<Admission>;
  join: (sessionId: string, signal: AbortSignal) => Promise<JoinGrant>;
  close: (sessionId: string) => Promise<void>;
  connect: (grant: JoinGrant, context: VoiceContext, signal: AbortSignal) => Promise<void>;
  ready: (signal: AbortSignal) => Promise<void>;
  startMicrophone: (signal: AbortSignal) => Promise<void>;
  stopNative: () => Promise<void>;
  disposeMedia: () => Promise<void>;
  flushDiagnostics?: (sessionId: string) => Promise<void>;
};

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
    const [native] = await Promise.allSettled([stopNative()]);
    const [media] = await Promise.allSettled([disposeMedia()]);
    // A late create/join/connect must settle before final cleanup and server close.
    const pendingStart = starting;
    const startup = pendingStart ? await Promise.allSettled([waitForStarting(pendingStart)]) : [];
    const finalMedia = await Promise.allSettled([disposeMedia()]);
    mediaReleased = media.status === 'fulfilled' && finalMedia[0].status === 'fulfilled';
    const diagnostics = await Promise.allSettled([flushDiagnostics()]);
    const server = await Promise.allSettled([closeServerOnce()]);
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
      throw new AggregateError(failures, 'VOICE_SESSION_CLEANUP_FAILED');
    }
    state = 'closed';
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
    starting = (async () => {
      admission = await ports.create(binding.context, abort.signal);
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
      const grant = await ports.join(admission.sessionId, abort.signal);
      assertStarting();
      if (grant.sessionId !== admission.sessionId || grant.contextRef !== context.conversationId)
        throw new Error('VOICE_JOIN_CONTEXT_MISMATCH');
      await ports.connect(grant, binding.context, abort.signal);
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
          .then(() => ports.ready(abort.signal))
          .then(() => finish(), finish);
      });
      assertStarting();
      if (admission.expiresAt <= Date.now()) throw new Error('VOICE_ADMISSION_EXPIRED');
      await ports.startMicrophone(abort.signal);
      assertStarting();
      state = 'ready';
    })();
    // Cleanup is outside starting to avoid awaiting our own unresolved promise.
    return starting.catch(async (error: Error) => {
      const cancelled = error.message === 'VOICE_SESSION_ENDED';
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
    updateContext,
    getState: () => state,
    isMediaReleased: () => mediaReleased,
    isReleased: () => resourcesReleased,
  };
}
