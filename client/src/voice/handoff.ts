import { z } from 'zod';
import { isVoiceInputContext, VoiceTurnError } from '@leaf/voice-text-bridge';
import type { VoiceTextBridge, TurnRequest } from '@leaf/voice-text-bridge';

const CHILD_ORIGIN = 'http://localhost:33090';
const PARENT_ORIGIN = 'http://127.0.0.1:33090';
const id = z.string().uuid();
const turnRequest = z
  .object({
    contract_version: z.literal('1'),
    type: z.literal('turn.request'),
    voice_session_id: id,
    request_id: id,
    platform_context_ref: id,
    text: z
      .string()
      .min(1)
      .max(8192)
      .refine((text) => text.trim().length > 0 && new TextEncoder().encode(text).length <= 8192),
    input_context: z.unknown().optional(),
  })
  .strict();

type Grant = {
  voiceSessionId: string;
  conversationId: string;
  expiresAt: string;
  serverUrl: string;
  participantToken: string;
};
type Bridge = Pick<VoiceTextBridge, 'accept' | 'delta' | 'complete' | 'fail' | 'reject'>;
export type VoiceHandoffMediaStatus = {
  connected: boolean;
  microphonePublished: boolean;
  microphoneEnabled: boolean;
  agentAudioSubscribed: boolean;
  audioPlaybackAllowed: boolean;
};
type Pending = {
  requestId: string;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** Listens before admission exists; cancellation fences late create/join results. */
export function createVoiceHandoffStartGate({
  child,
  onRequest,
  onCancel,
  timeoutMs = 15000,
  host = window,
}: {
  child: Window;
  onRequest: (requestId: string, signal: AbortSignal) => Promise<void>;
  onCancel: () => void;
  timeoutMs?: number;
  host?: Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
}) {
  if (
    host.location.origin !== PARENT_ORIGIN ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  )
    throw new Error('VOICE_HANDOFF_INVALID');
  const abort = new AbortController();
  let requestId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let cancelled = false;
  let completed = false;
  const cancel = () => {
    if (disposed || cancelled) return;
    cancelled = true;
    abort.abort();
    if (timer) clearTimeout(timer);
    try {
      if (requestId)
        child.postMessage(
          { protocol: 1, type: 'leaf.voice.handoff.cancel.v1', requestId },
          CHILD_ORIGIN,
        );
    } finally {
      onCancel();
    }
  };
  const receive = (event: MessageEvent) => {
    if (
      disposed ||
      cancelled ||
      event.origin !== CHILD_ORIGIN ||
      event.source !== child ||
      !event.data ||
      typeof event.data !== 'object'
    )
      return;
    const message = event.data as Record<string, unknown>;
    if (message.protocol !== 1) return;
    if (
      message.type === 'leaf.voice.handoff.cancel.v1' &&
      requestId &&
      message.requestId === requestId
    ) {
      cancel();
      return;
    }
    if (
      message.type !== 'leaf.voice.handoff.request.v1' ||
      requestId ||
      !id.safeParse(message.requestId).success
    )
      return;
    requestId = message.requestId as string;
    timer = setTimeout(cancel, timeoutMs);
    void Promise.resolve()
      .then(() => {
        if (abort.signal.aborted) return;
        return onRequest(requestId!, abort.signal);
      })
      .then(() => {
        if (timer) clearTimeout(timer);
        completed = true;
      }, cancel);
  };
  host.addEventListener('message', receive as EventListener);
  return {
    cancel,
    dispose() {
      if (disposed) return;
      if (requestId && !completed) cancel();
      if (timer) clearTimeout(timer);
      disposed = true;
      host.removeEventListener('message', receive as EventListener);
    },
  };
}

/** Bound to a single trusted iframe and admission; never accepts another origin or session. */
export function createVoiceHandoffParent({
  child,
  grant,
  onTurn,
  onCancel,
  onReady,
  onClose,
  onMediaClosed,
  onMediaStatus,
  onMediaError,
  onSessionError,
  timeoutMs = 15000,
  host = window,
}: {
  child: Window;
  grant: Grant;
  onTurn: (request: TurnRequest) => Promise<void>;
  onCancel: (requestId: string) => Promise<void>;
  onReady: () => void;
  onClose: (closeRequestId: string) => void;
  onMediaClosed: (result: {
    closeRequestId: string;
    mediaClosed: boolean;
    bridgeDisposed: boolean;
  }) => void;
  onMediaStatus: (status: VoiceHandoffMediaStatus) => void;
  onMediaError: () => void;
  onSessionError: () => void;
  timeoutMs?: number;
  host?: Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'>;
}) {
  if (
    host.location.origin !== PARENT_ORIGIN ||
    !id.safeParse(grant.voiceSessionId).success ||
    !id.safeParse(grant.conversationId).success ||
    !Number.isFinite(Date.parse(grant.expiresAt)) ||
    Date.parse(grant.expiresAt) <= Date.now() ||
    Date.parse(grant.expiresAt) - Date.now() > 900000 ||
    typeof grant.participantToken !== 'string' ||
    !grant.participantToken.trim() ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  )
    throw new Error('VOICE_HANDOFF_INVALID');
  try {
    const url = new URL(grant.serverUrl);
    if (
      url.protocol !== 'wss:' &&
      !(url.protocol === 'ws:' && ['127.0.0.1', '[::1]'].includes(url.hostname))
    )
      throw new Error('invalid');
  } catch {
    throw new Error('VOICE_HANDOFF_INVALID');
  }
  let disposed = false;
  let granted = false;
  let handoffRequestId: string | undefined;
  let ready = false;
  let closing = false;
  let closeId: string | undefined;
  let receiptReceived = false;
  const pending = new Map<string, Pending>();
  const seenRequests = new Set<string>();
  const commandQueues = new Map<string, Promise<void>>();
  const failedRequests = new Set<string>();
  const generationRefs = new Map<string, string>();
  const terminalRequests = new Set<string>();
  const cancellations = new Map<string, Promise<void>>();
  const send = (message: Record<string, unknown>) => {
    if (disposed) throw new Error('VOICE_HANDOFF_CLOSED');
    child.postMessage(
      {
        protocol: 1,
        voiceSessionId: grant.voiceSessionId,
        conversationId: grant.conversationId,
        ...message,
      },
      CHILD_ORIGIN,
    );
  };
  const command = (requestId: string, name: string, fields: Record<string, unknown> = {}) => {
    if (
      disposed ||
      closing ||
      !ready ||
      Date.parse(grant.expiresAt) <= Date.now() ||
      !id.safeParse(requestId).success
    )
      return Promise.reject(new Error('VOICE_HANDOFF_NOT_READY'));
    const operation = (commandQueues.get(requestId) ?? Promise.resolve()).then(() => {
      if (
        disposed ||
        closing ||
        Date.parse(grant.expiresAt) <= Date.now() ||
        failedRequests.has(requestId)
      )
        throw new Error('VOICE_HANDOFF_NOT_READY');
      const commandId = crypto.randomUUID();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(commandId);
          reject(new Error('VOICE_HANDOFF_COMMAND_TIMEOUT'));
        }, timeoutMs);
        pending.set(commandId, { requestId, resolve, reject, timer });
        try {
          send({
            type: 'leaf.voice.turn.command.v1',
            commandId,
            requestId,
            command: name,
            ...fields,
          });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(commandId);
          reject(error);
        }
      });
    });
    const tracked = operation.catch((error: unknown) => {
      failedRequests.add(requestId);
      throw error;
    });
    commandQueues.set(requestId, tracked);
    void tracked.then(
      () => {
        if (commandQueues.get(requestId) === tracked) commandQueues.delete(requestId);
      },
      () => {
        if (commandQueues.get(requestId) === tracked) commandQueues.delete(requestId);
      },
    );
    return tracked;
  };
  const bridge: Bridge = {
    accept: (requestId, generationRef) => {
      if (!seenRequests.has(requestId) || generationRefs.has(requestId) || !generationRef.trim())
        return Promise.reject(new Error('VOICE_HANDOFF_NOT_READY'));
      generationRefs.set(requestId, generationRef);
      return command(requestId, 'accept', { generationRef });
    },
    delta: (requestId, text) => command(requestId, 'delta', { text }),
    complete: (requestId) =>
      command(requestId, 'complete').then(() => {
        terminalRequests.add(requestId);
      }),
    fail: (requestId, errorCode) =>
      command(requestId, 'fail', { errorCode }).then(() => {
        terminalRequests.add(requestId);
      }),
    reject: (requestId, errorCode) =>
      command(requestId, 'reject', { errorCode }).then(() => {
        terminalRequests.add(requestId);
      }),
  };
  const receive = (event: MessageEvent) => {
    if (
      disposed ||
      event.origin !== CHILD_ORIGIN ||
      event.source !== child ||
      !event.data ||
      typeof event.data !== 'object'
    )
      return;
    const message = event.data as Record<string, unknown>;
    if (message.protocol !== 1) return;
    if (message.type === 'leaf.voice.handoff.request.v1') {
      if (typeof message.requestId === 'string') grantRequest(message.requestId);
      return;
    }
    if (message.type === 'leaf.voice.handoff.cancel.v1') {
      if (!closing && handoffRequestId && message.requestId === handoffRequestId) {
        closing = true;
        closeId = crypto.randomUUID();
        onClose(closeId);
      }
      return;
    }
    if (
      !granted ||
      message.voiceSessionId !== grant.voiceSessionId ||
      message.conversationId !== grant.conversationId
    )
      return;
    if (message.type === 'leaf.voice.session.ready.v1') {
      if (!ready && !closing && Date.parse(grant.expiresAt) > Date.now()) {
        ready = true;
        onReady();
      }
      return;
    }
    if (
      message.type === 'leaf.voice.media.status.v1' &&
      ready &&
      !closing &&
      Date.parse(grant.expiresAt) > Date.now()
    ) {
      const fields = [
        'connected',
        'microphonePublished',
        'microphoneEnabled',
        'agentAudioSubscribed',
        'audioPlaybackAllowed',
      ] as const;
      if (fields.some((field) => typeof message[field] !== 'boolean')) return;
      onMediaStatus({
        connected: message.connected as boolean,
        microphonePublished: message.microphonePublished as boolean,
        microphoneEnabled: message.microphoneEnabled as boolean,
        agentAudioSubscribed: message.agentAudioSubscribed as boolean,
        audioPlaybackAllowed: message.audioPlaybackAllowed as boolean,
      });
      return;
    }
    if (
      message.type === 'leaf.voice.media.error.v1' &&
      message.errorCode === 'MEDIA_DEVICE_FAILED' &&
      !closing
    ) {
      onMediaError();
      return;
    }
    if (
      message.type === 'leaf.voice.session.error.v1' &&
      message.errorCode === 'VOICE_CHILD_SESSION_FAILED' &&
      !closing
    ) {
      closing = true;
      onSessionError();
      return;
    }
    if (
      message.type === 'leaf.voice.turn.command.result.v1' &&
      typeof message.commandId === 'string'
    ) {
      const operation = pending.get(message.commandId);
      if (
        !operation ||
        message.requestId !== operation.requestId ||
        typeof message.success !== 'boolean'
      )
        return;
      pending.delete(message.commandId);
      clearTimeout(operation.timer);
      if (message.success) operation.resolve();
      else {
        const reference = generationRefs.get(operation.requestId);
        if (
          typeof message.errorCode === 'string' &&
          ['VOICE_TURN_CANCELLED', 'STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'].includes(
            message.errorCode,
          ) &&
          typeof message.generationRef === 'string' &&
          message.generationRef === reference
        )
          operation.reject(new VoiceTurnError(message.errorCode, operation.requestId, reference));
        else operation.reject(new Error('VOICE_ENGINE_COMMAND_FAILED'));
      }
      return;
    }
    if (
      message.type === 'leaf.voice.turn.request.v1' &&
      ready &&
      !closing &&
      Date.parse(grant.expiresAt) > Date.now()
    ) {
      const parsed = turnRequest.safeParse(message.request);
      if (
        !parsed.success ||
        parsed.data.voice_session_id !== grant.voiceSessionId ||
        parsed.data.platform_context_ref !== grant.conversationId ||
        (parsed.data.input_context !== undefined &&
          !isVoiceInputContext(parsed.data.input_context, parsed.data.text))
      )
        return;
      const request = parsed.data as TurnRequest;
      if (seenRequests.has(request.request_id) || seenRequests.size >= 1024) return;
      seenRequests.add(request.request_id);
      void onTurn(request).then(
        () => {
          if (!disposed)
            send({
              type: 'leaf.voice.turn.finished.v1',
              requestId: request.request_id,
              success: true,
            });
        },
        () => {
          if (!disposed)
            send({
              type: 'leaf.voice.turn.finished.v1',
              requestId: request.request_id,
              success: false,
            });
        },
      );
      return;
    }
    if (
      message.type === 'leaf.voice.turn.cancel.v1' &&
      id.safeParse(message.requestId).success &&
      seenRequests.has(message.requestId as string)
    ) {
      const requestId = message.requestId as string;
      const reference = generationRefs.get(requestId);
      if (
        terminalRequests.has(requestId) ||
        (message.generationRef !== undefined &&
          (typeof message.generationRef !== 'string' || message.generationRef !== reference))
      )
        return;
      let cancellation = cancellations.get(requestId);
      if (!cancellation) {
        cancellation = onCancel(requestId);
        cancellations.set(requestId, cancellation);
      }
      void cancellation.then(
        () => {
          if (!disposed)
            send({ type: 'leaf.voice.turn.cancel.finished.v1', requestId, success: true });
        },
        () => {
          if (!disposed)
            send({ type: 'leaf.voice.turn.cancel.finished.v1', requestId, success: false });
        },
      );
      return;
    }
    if (
      message.type === 'leaf.voice.session.close.request.v1' &&
      id.safeParse(message.closeRequestId).success
    ) {
      if (closeId && closeId !== message.closeRequestId && !receiptReceived) {
        return;
      }
      if (!closeId) {
        closeId = message.closeRequestId as string;
        closing = true;
        onClose(closeId);
      }
      return;
    }
    if (
      message.type === 'leaf.voice.session.media.closed.v1' &&
      closeId &&
      !receiptReceived &&
      message.closeRequestId === closeId &&
      typeof message.mediaClosed === 'boolean' &&
      typeof message.bridgeDisposed === 'boolean'
    ) {
      receiptReceived = message.mediaClosed && message.bridgeDisposed;
      onMediaClosed({
        closeRequestId: closeId,
        mediaClosed: message.mediaClosed,
        bridgeDisposed: message.bridgeDisposed,
      });
    }
  };
  const grantRequest = (requestId: string) => {
    if (!id.safeParse(requestId).success || disposed) return false;
    if (closing) {
      send({ type: 'leaf.voice.handoff.cancel.v1', requestId });
      return false;
    }
    if (granted || Date.parse(grant.expiresAt) <= Date.now()) return false;
    granted = true;
    handoffRequestId = requestId;
    send({ type: 'leaf.voice.handoff.grant.v1', requestId, grant });
    return true;
  };
  const expiryTimer = setTimeout(
    () => {
      if (disposed || closing) return;
      closing = true;
      closeId = crypto.randomUUID();
      onClose(closeId);
    },
    Math.max(0, Date.parse(grant.expiresAt) - Date.now()),
  );
  host.addEventListener('message', receive as EventListener);
  return {
    bridge,
    grantRequest,
    stop(closeRequestId: string) {
      if (!id.safeParse(closeRequestId).success || (closeId && closeId !== closeRequestId))
        throw new Error('VOICE_HANDOFF_CLOSE_INVALID');
      closeId = closeRequestId;
      closing = true;
      send({ type: 'leaf.voice.session.stop.v1', closeRequestId });
    },
    dispose() {
      disposed = true;
      clearTimeout(expiryTimer);
      host.removeEventListener('message', receive as EventListener);
      for (const operation of pending.values()) {
        clearTimeout(operation.timer);
        operation.reject(new Error('VOICE_HANDOFF_CLOSED'));
      }
      pending.clear();
    },
  };
}
