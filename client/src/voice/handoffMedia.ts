import type { VoiceContext } from './binding';
import type { VoiceHandoffMediaStatus } from './handoff';
import type { JoinGrant, SessionPorts } from './session';

type Receipt = { closeRequestId: string; mediaClosed: boolean; bridgeDisposed: boolean };
type Parent = { grantRequest: (requestId: string) => boolean; stop: (id: string) => void };
type Events = {
  onReady: () => void;
  onMediaStatus: (status: VoiceHandoffMediaStatus) => void;
  onMediaError: () => void;
  onSessionError: () => void;
  onClose: (closeRequestId: string) => void;
  onMediaClosed: (receipt: Receipt) => void;
};

/** The factory must bind the join grant to the previously verified admission and expiry. */
export function createHandoffMedia({
  requestId,
  createParent,
  onClose,
  timeoutMs = 15000,
}: {
  requestId: string;
  createParent: (grant: JoinGrant, context: VoiceContext, events: Events) => Parent;
  onClose: () => void;
  timeoutMs?: number;
}) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  )
    throw new Error('VOICE_HANDOFF_INVALID');
  let parent: Parent | undefined;
  let connected = false;
  let closing = false;
  let ready = false;
  let microphone = false;
  let failure: Error | undefined;
  let closeId: string | undefined;
  let released = false;
  let cleanup: Promise<void> | undefined;
  let receipt: Receipt | undefined;
  let cleanupAttempted = false;
  const waiters = new Set<() => void>();
  const notify = () => {
    for (const waiter of [...waiters]) waiter();
  };
  const fail = (code: string) => {
    failure ??= new Error(code);
    notify();
  };
  const wait = (condition: () => boolean, signal: AbortSignal, timeoutCode: string) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail(timeoutCode), timeoutMs);
      const check = () => {
        if (signal.aborted || closing || failure || condition()) {
          clearTimeout(timer);
          waiters.delete(check);
          signal.removeEventListener('abort', check);
          if (signal.aborted || closing) reject(new Error('VOICE_SESSION_ENDED'));
          else if (failure) reject(failure);
          else resolve();
        }
      };
      waiters.add(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  let settleReceipt: ((receipt: Receipt) => void) | undefined;
  const events: Events = {
    onReady: () => {
      if (!closing && connected && !failure) {
        ready = true;
        notify();
      }
    },
    onMediaStatus: (status) => {
      if (closing || !connected || failure) return;
      microphone = status.connected && status.microphonePublished && status.microphoneEnabled;
      notify();
    },
    onMediaError: () => {
      if (!closing) fail('VOICE_MEDIA_DEVICE_FAILED');
    },
    onSessionError: () => {
      if (!closing) fail('VOICE_HANDOFF_SESSION_FAILED');
    },
    onClose: (id) => {
      if (closing) return;
      if (!closeId) closeId = id;
      closing = true;
      notify();
      onClose();
    },
    onMediaClosed: (result) => {
      if (
        !closing ||
        result.closeRequestId !== closeId ||
        receipt ||
        (cleanupAttempted && !settleReceipt)
      )
        return;
      receipt = result;
      settleReceipt?.(result);
    },
  };
  const ports: Pick<SessionPorts, 'connect' | 'ready' | 'startMicrophone' | 'disposeMedia'> = {
    async connect(grant, context, signal) {
      if (signal.aborted || closing) throw new Error('VOICE_SESSION_ENDED');
      if (parent || !grant.sessionId || grant.contextRef !== context.conversationId)
        throw new Error('VOICE_HANDOFF_INVALID');
      parent = createParent(grant, context, events);
      if (signal.aborted || closing) throw new Error('VOICE_SESSION_ENDED');
      connected = true;
      if (!parent.grantRequest(requestId)) {
        fail('VOICE_HANDOFF_GRANT_FAILED');
        throw failure;
      }
      if (signal.aborted || closing) throw new Error('VOICE_SESSION_ENDED');
    },
    ready: (signal) => wait(() => ready, signal, 'VOICE_HANDOFF_READY_TIMEOUT'),
    startMicrophone: (signal) =>
      wait(() => ready && microphone, signal, 'VOICE_HANDOFF_MICROPHONE_TIMEOUT'),
    disposeMedia() {
      if (released) return Promise.resolve();
      if (cleanup) return cleanup;
      closing = true;
      notify();
      if (!parent || !connected) {
        released = true;
        return Promise.resolve();
      }
      const id = closeId ?? crypto.randomUUID();
      closeId = id;
      cleanupAttempted = true;
      const operation = new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          settleReceipt = undefined;
          if (error) reject(error);
          else {
            released = true;
            resolve();
          }
        };
        const timer = setTimeout(() => finish(new Error('VOICE_MEDIA_CLEANUP_TIMEOUT')), timeoutMs);
        settleReceipt = (receipt) => {
          if (receipt.closeRequestId !== id) return;
          finish(
            receipt.mediaClosed && receipt.bridgeDisposed
              ? undefined
              : new Error('VOICE_MEDIA_CLEANUP_FAILED'),
          );
        };
        if (receipt) {
          settleReceipt(receipt);
          return;
        }
        try {
          parent!.stop(id);
        } catch {
          finish(new Error('VOICE_MEDIA_CLEANUP_FAILED'));
        }
      });
      cleanup = operation.catch((error: unknown) => {
        cleanup = undefined;
        receipt = undefined;
        throw error;
      });
      return cleanup;
    },
  };
  return { ports };
}
