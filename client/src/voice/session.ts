import { createVoiceBinding } from './binding';
import type { VoiceContext } from './binding';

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
};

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
  let mediaReleased = false;
  const abort = new AbortController();
  const closeServerOnce = () => {
    const sessionId = admission?.sessionId;
    if (!sessionId) return Promise.resolve();
    serverClosing ??= Promise.resolve()
      .then(() => ports.close(sessionId))
      .catch((error: unknown) => {
        serverClosing = undefined;
        throw error;
      });
    return serverClosing;
  };
  const binding = createVoiceBinding(context, async () => {
    mediaReleased = false;
    const [native] = await Promise.allSettled([Promise.resolve().then(ports.stopNative)]);
    const [media] = await Promise.allSettled([Promise.resolve().then(ports.disposeMedia)]);
    // A late create/join/connect must settle before final cleanup and server close.
    if (starting)
      await starting.then(
        () => undefined,
        () => undefined,
      );
    const final = await Promise.allSettled([
      Promise.resolve().then(ports.disposeMedia),
      closeServerOnce(),
    ]);
    mediaReleased = media.status === 'fulfilled' && final[0].status === 'fulfilled';
    const failures = [native, media, ...final].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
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
      if (!closing) {
        await close();
        // Keep explicit cancellation distinguishable from an unexpected
        // admission/join/connect failure after automatic cleanup completes.
        state = 'failed';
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
  };
}
