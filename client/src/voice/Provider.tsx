import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Alert, Button } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { EModelEndpoint } from 'librechat-data-provider';
import { VoiceTurnError } from '@leaf/voice-text-bridge';
import type { ReactNode } from 'react';
import type { VoiceFailureContext, VoiceFailurePhase } from './diagnostics';
import type { VoiceControls } from './controls';
import type { VoiceContext } from './binding';
import {
  armVoiceBootstrap,
  bootstrapVoiceConversation,
  clearVoiceBootstrap,
  consumeVoiceBootstrap,
  pendingVoiceBootstrap,
} from './bootstrap';
import {
  holdLeafConversationRoomRefresh,
  useLeafConversationRoom,
} from '~/data-provider/Leaf/hooks';
import { publishPrimaryVoice, removePrimaryVoice, usePrimaryVoiceControls } from './controls';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import { useChatSettings } from '~/Providers/ChatSettingsContext';
import { useGetAgentByIdQuery } from '~/data-provider/Agents';
import { currentContext } from '~/data-provider/Leaf/context';
import { abortStream } from '~/data-provider/SSE/mutations';
import { isVoiceRecordingTestConversation } from './mode';
import { useChatContext } from '~/Providers/ChatContext';
import { useAuthContext } from '~/hooks/AuthContext';
import { createVoiceHandoffStartGate, createVoiceHandoffParent } from './handoff';
import { createHandoffMedia } from './handoffMedia';
import { createVoiceRequests } from './requests';
import { logVoiceFailure } from './diagnostics';
import { createVoiceSession } from './session';
import { persistVoiceEvent } from './journal';
import { VoiceOutputCapture } from './Output';
import { createVoiceRoom } from './room';
import { globalAudioId } from '~/common';
import { createVoiceApi } from './api';
import { useLocalize } from '~/hooks';

const Context = createContext<VoiceControls | null>(null);
export const useNaturalVoice = () => {
  const local = useContext(Context);
  const primary = usePrimaryVoiceControls();
  return local ?? primary;
};
const OPERATION_TIMEOUT_MS = 30000;
type HandoffStart = {
  child: Window;
  requestId: string;
  signal: AbortSignal;
  delivered: () => void;
};

export function NaturalVoiceProvider({ index, children }: { index: number; children: ReactNode }) {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const { conversation, setConversation, ask, submissionReady, canSubmit } = useChatContext();
  const { config } = useChatSettings();
  const configuredModel =
    user?.provider === 'leaf' && conversation?.spec
      ? config.modelSpecs?.find((spec) => spec.name === conversation.spec)?.preset?.model
      : undefined;
  const needsAgentModel =
    user?.provider === 'leaf' &&
    conversation?.endpoint === EModelEndpoint.agents &&
    !!conversation.agent_id &&
    !configuredModel &&
    !conversation.model;
  const agentQuery = useGetAgentByIdQuery(conversation?.agent_id, { enabled: needsAgentModel });
  const agentModel =
    needsAgentModel &&
    !agentQuery.isLoading &&
    !agentQuery.isError &&
    agentQuery.data?.id === conversation?.agent_id
      ? agentQuery.data.model
      : undefined;
  const voiceModel = configuredModel || conversation?.model || agentModel;
  const navigate = useNavigate();
  const lifecycle = useOptionalLeafLifecycle();
  const queryClient = useQueryClient();
  const existingConversation =
    !!conversation?.conversationId && conversation.conversationId !== 'new';
  const [state, setState] = useState<
    'off' | 'starting' | 'ready' | 'speaking' | 'closing' | 'failed'
  >('off');
  const boundRoom = useLeafConversationRoom(
    user?.id ?? '',
    conversation?.conversationId ?? undefined,
    user?.provider === 'leaf' && !!lifecycle?.context.data && !lifecycle.context.locked,
  );
  const boundView = lifecycle?.context.data
    ? currentContext({ ...lifecycle.context.data, room: boundRoom.data ?? null })
    : undefined;
  const room = (() => {
    if (!existingConversation) return getLeafRequestRoom(queryClient, user);
    if (boundRoom.error || boundRoom.isLoading) return undefined;
    if (boundView?.room?.state !== 'READY') return undefined;
    return boundView.room;
  })();
  const groupId = room?.type === 'single' ? room.groupIds[0] : undefined;
  const canBootstrap =
    user?.provider === 'leaf' &&
    !!user.id &&
    !lifecycle?.context.locked &&
    !existingConversation &&
    !!groupId &&
    !!voiceModel &&
    (conversation?.endpoint === EModelEndpoint.openAI ||
      (conversation?.endpoint === EModelEndpoint.agents && !!conversation.agent_id));
  const context = useMemo<VoiceContext | undefined>(
    () =>
      user?.provider === 'leaf' &&
      !lifecycle?.context.locked &&
      groupId &&
      conversation?.conversationId &&
      conversation.conversationId !== 'new' &&
      voiceModel &&
      (conversation.endpoint === EModelEndpoint.openAI ||
        (conversation.endpoint === EModelEndpoint.agents && !!conversation.agent_id))
        ? {
            principalId: user.id,
            groupId,
            conversationId: conversation.conversationId,
            agentId:
              conversation.endpoint === EModelEndpoint.agents ? conversation.agent_id! : null,
            model: voiceModel,
            endpoint: conversation.endpoint,
          }
        : undefined,
    [
      user?.provider,
      user?.id,
      lifecycle?.context.locked,
      groupId,
      conversation?.conversationId,
      voiceModel,
      conversation?.endpoint,
      conversation?.agent_id,
    ],
  );
  const contextKey = context ? JSON.stringify(context) : undefined;
  const audio = useRef<HTMLAudioElement>(null);
  // Enable only for a separately verified packaged child at the exact local URL.
  const handoffUrl = (() => {
    if (typeof window === 'undefined' || window.location.origin !== 'http://127.0.0.1:33090')
      return undefined;
    const candidate = 'http://localhost:33090/voice-engine/';
    return import.meta.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL === candidate ? candidate : undefined;
  })();
  const [handoffOpen, setHandoffOpen] = useState(false);
  const handoffFrame = useRef<HTMLIFrameElement>(null);
  const handoffGate = useRef<ReturnType<typeof createVoiceHandoffStartGate>>();
  const handoffParent = useRef<ReturnType<typeof createVoiceHandoffParent>>();
  const recordingTest =
    import.meta.env.DEV && isVoiceRecordingTestConversation(conversation?.conversationId);
  const [recordingFile, setRecordingFile] = useState<File>();
  const recordingRoom = useRef<ReturnType<typeof createVoiceRoom>>();
  const session = useRef<ReturnType<typeof createVoiceSession>>();
  const [status, setStatus] = useState('Off');
  const [failureNotice, setFailureNotice] = useState<{ id: number; message: string }>();
  const failureSequence = useRef(0);
  const [nativeBusy, setNativeBusyState] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [mediaReleased, setMediaReleased] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [failureCleanupPending, setFailureCleanupPending] = useState(false);
  const bootstrapAbort = useRef<AbortController>();
  const requestIdentity = useRef<string>();
  const bootstrapIdentity = canBootstrap
    ? JSON.stringify([
        user?.id,
        groupId,
        conversation?.conversationId,
        conversation?.agent_id,
        voiceModel,
        conversation?.endpoint,
      ])
    : undefined;
  const currentBootstrapIdentity = useRef(bootstrapIdentity);
  currentBootstrapIdentity.current = bootstrapIdentity;
  const primaryOwner = useRef<object>({});
  const askRef = useRef(ask);
  askRef.current = ask;
  const canSubmitRef = useRef(canSubmit);
  canSubmitRef.current = canSubmit;
  const nativeSubmissionReady = useRef(submissionReady);
  nativeSubmissionReady.current = submissionReady;
  const nativeRequests = useRef<ReturnType<typeof createVoiceRequests>>();
  const notifyFailure = useCallback((message: string) => {
    failureSequence.current += 1;
    setFailureNotice({ id: failureSequence.current, message });
  }, []);
  useLayoutEffect(() => {
    nativeRequests.current?.setNativeReady(submissionReady);
  });

  useEffect(() => {
    if (
      !user?.id ||
      !conversation?.conversationId ||
      !existingConversation ||
      (state !== 'starting' && state !== 'ready' && state !== 'speaking' && state !== 'closing')
    )
      return;
    return holdLeafConversationRoomRefresh(queryClient, user.id, conversation.conversationId);
  }, [conversation?.conversationId, existingConversation, queryClient, state, user?.id]);

  useEffect(() => {
    if (!failureNotice) return;
    const timer = window.setTimeout(
      () => setFailureNotice((current) => (current?.id === failureNotice.id ? undefined : current)),
      15000,
    );
    return () => window.clearTimeout(timer);
  }, [failureNotice]);

  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    const setSpeaking = () => {
      if (session.current?.getState() !== 'ready') return;
      setState('speaking');
      setStatus(localize('com_ui_voice_speaking'));
    };
    const setListening = () => {
      if (session.current?.getState() !== 'ready') return;
      setState('ready');
      setStatus(localize('com_ui_voice_listening'));
    };
    element.addEventListener('playing', setSpeaking);
    for (const event of ['pause', 'waiting', 'stalled', 'ended'])
      element.addEventListener(event, setListening);
    return () => {
      element.removeEventListener('playing', setSpeaking);
      for (const event of ['pause', 'waiting', 'stalled', 'ended'])
        element.removeEventListener(event, setListening);
    };
  }, [localize]);

  useEffect(
    () => () => {
      const owned = session.current;
      setEnabled(false);
      if (owned) {
        setState('closing');
        void owned.close().then(
          () => {
            if (session.current === owned) {
              setMediaReleased(owned.isMediaReleased());
              session.current = undefined;
              setState('off');
              setStatus('Off');
            }
          },
          (error) => {
            if (session.current !== owned) return;
            setMediaReleased(owned.isMediaReleased());
            if (owned.isReleased()) session.current = undefined;
            logVoiceFailure('cleanup', error);
            const message = localize('com_ui_voice_cleanup_failed');
            setState('failed');
            setStatus(message);
            notifyFailure(message);
          },
        );
      }
    },
    [contextKey, localize, notifyFailure],
  );

  useEffect(() => {
    if (bootstrapAbort.current && requestIdentity.current !== bootstrapIdentity) {
      bootstrapAbort.current.abort();
      clearVoiceBootstrap();
      setEnabled(false);
      setState('failed');
      const message = localize('com_ui_voice_context_changed');
      setStatus(message);
      notifyFailure(message);
    }
  }, [bootstrapIdentity, localize, notifyFailure]);

  useEffect(
    () => () => {
      bootstrapAbort.current?.abort();
    },
    [],
  );

  const end = useCallback(async () => {
    const owned = session.current;
    setEnabled(false);
    handoffGate.current?.cancel();
    if (!owned) {
      setHandoffOpen(false);
      setState('off');
      setStatus('Off');
      return;
    }
    setState('closing');
    setStatus(localize('com_ui_voice_ending'));
    try {
      await owned.close();
      if (session.current === owned) {
        setMediaReleased(owned.isMediaReleased());
        session.current = undefined;
        setHandoffOpen(false);
        setState('off');
        setStatus('Off');
      }
    } catch (error) {
      if (session.current !== owned) return;
      setMediaReleased(owned.isMediaReleased());
      if (owned.isReleased()) session.current = undefined;
      logVoiceFailure('cleanup', error);
      const message = localize('com_ui_voice_cleanup_failed');
      setState('failed');
      setStatus(message);
      notifyFailure(message);
    }
  }, [localize, notifyFailure]);
  const setNativeBusy = useCallback(
    (busy: boolean) => {
      setNativeBusyState(busy);
      if (busy && session.current) void end();
    },
    [end],
  );
  const start = useCallback(async (handoff?: HandoffStart) => {
    if (!context || !audio.current || session.current || nativeBusy) return;
    if (recordingTest && !recordingFile) {
      setEnabled(false);
      setStatus(localize('com_ui_voice_recording_required'));
      return;
    }
    setFailureNotice(undefined);
    setMediaReleased(false);
    setState('starting');
    setStatus(localize('com_ui_voice_connecting'));
    let reportingFailure = false;
    const fail = (error: unknown, phase: VoiceFailurePhase = 'session') => {
      const ownedSession = session.current;
      const sessionState = ownedSession?.getState() ?? 'off';
      const isTurnError = error instanceof VoiceTurnError && error.scope === 'turn';
      const hasTurnRequestId = isTurnError && error.requestId.trim().length > 0;
      const safeTurnRequestId =
        hasTurnRequestId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          error.requestId,
        )
          ? error.requestId
          : undefined;
      let failureScope: VoiceFailureContext['failure_scope'] = 'session';
      if (isTurnError) failureScope = hasTurnRequestId ? 'turn' : 'unscoped';
      if (isTurnError && hasTurnRequestId) {
        if (error.message === 'VOICE_TURN_CANCELLED') {
          const context: VoiceFailureContext = {
            failure_scope: 'turn',
            session_state: sessionState,
            notice_decision: 'ignored_cancel',
            ...(safeTurnRequestId ? { request_id: safeTurnRequestId } : {}),
          };
          const details = logVoiceFailure(phase, error, context);
          ownedSession?.recordFailure(details.phase, details.error_code, {
            scope: 'turn',
            sessionState,
            noticeDecision: 'ignored_cancel',
            requestId: safeTurnRequestId,
          });
          console.info(
            '[NaturalVoice] Turn cancelled',
            JSON.stringify({ ...context, generation_ref: error.generationRef }),
          );
          return;
        }
        const context: VoiceFailureContext = {
          failure_scope: 'turn',
          session_state: sessionState,
          notice_decision: 'shown_keep_session',
          ...(safeTurnRequestId ? { request_id: safeTurnRequestId } : {}),
        };
        const details = logVoiceFailure(phase, error, context);
        ownedSession?.recordFailure(details.phase, details.error_code, {
          scope: 'turn',
          sessionState,
          noticeDecision: 'shown_keep_session',
          requestId: safeTurnRequestId,
        });
        // Identified turn outcomes stay local to that request. Unscoped errors
        // and room/transport failures still close the session below.
        notifyFailure(localize('com_ui_voice_failed'));
        return;
      }
      if (reportingFailure) {
        const details = logVoiceFailure(phase, error, {
          failure_scope: failureScope,
          session_state: sessionState,
          notice_decision: 'suppressed_duplicate',
        });
        ownedSession?.recordFailure(details.phase, details.error_code, {
          scope: failureScope,
          sessionState,
          noticeDecision: 'suppressed_duplicate',
        });
        return;
      }
      reportingFailure = true;
      setEnabled(false);
      const noticeDecision = ownedSession ? 'shown_close_session' : 'shown_no_session';
      const context: VoiceFailureContext = {
        failure_scope: failureScope,
        session_state: sessionState,
        notice_decision: noticeDecision,
      };
      const details = logVoiceFailure(phase, error, context);
      ownedSession?.recordFailure(details.phase, details.error_code, {
        scope: failureScope,
        sessionState,
        noticeDecision,
      });
      const message = localize('com_ui_voice_failed');
      setState('failed');
      setStatus(message);
      notifyFailure(message);
      const owned = ownedSession;
      if (!owned) {
        setEnabled(false);
        return;
      }
      setFailureCleanupPending(true);
      void owned.close().then(
        () => {
          if (session.current === owned) {
            setMediaReleased(owned.isMediaReleased());
            session.current = undefined;
            setEnabled(false);
          }
          setFailureCleanupPending(false);
        },
        (error) => {
          setFailureCleanupPending(false);
          if (session.current !== owned) return;
          setMediaReleased(owned.isMediaReleased());
          if (owned.isReleased()) session.current = undefined;
          logVoiceFailure('cleanup', error);
          const message = localize('com_ui_voice_cleanup_failed');
          setStatus(message);
          notifyFailure(message);
        },
      );
    };
    let owned: ReturnType<typeof createVoiceSession> | undefined;
    let handoffSessionReady: Promise<void> | undefined;
    const earlyCancelledTurns = new Set<string>();
    try {
      const nativeAudio = document.getElementById(globalAudioId);
      if (nativeAudio instanceof HTMLMediaElement) nativeAudio.pause();
      let admissionExpiry = 0;
      let parent: ReturnType<typeof createVoiceHandoffParent> | undefined;
      const media = handoff
        ? undefined
        : createVoiceRoom(
            audio.current,
            {
              onReady: () => undefined,
              onTurn: async (request) => {
                if (owned?.getState() !== 'ready') {
              await media?.getBridge()?.reject(request.request_id, 'PLATFORM_UNAVAILABLE');
                  return;
                }
                await requests.onTurn(request);
              },
              onCancel: (requestId) => requests.onCancel(requestId),
              onError: (error) => fail(error, 'bridge'),
            },
            OPERATION_TIMEOUT_MS,
            undefined,
            (phase, error) => fail(error, phase),
            {
              update: () => undefined,
              fail: (error) => {
                const details = logVoiceFailure('transcription', error);
                if (session.current !== owned) return;
                owned?.recordFailure(details.phase, details.error_code, {
                  scope: 'session',
                  sessionState: owned.getState(),
                });
              },
            },
            recordingTest ? recordingFile : undefined,
          );
      recordingRoom.current = media;
      const getBridge = () => {
        const bridge = handoff ? parent?.bridge : media?.getBridge();
        if (!bridge) throw new Error('VOICE_BRIDGE_NOT_CONNECTED');
        return bridge;
      };
      const requests = createVoiceRequests({
        index,
        conversationId: context.conversationId,
        ask: (...args) => askRef.current(...args),
        isNativeReady: () => canSubmitRef.current(),
        bridge: {
          accept: (...args) => getBridge().accept(...args),
          delta: (...args) => getBridge().delta(...args),
          complete: (...args) => getBridge().complete(...args),
          fail: (...args) => getBridge().fail(...args),
          reject: (...args) => getBridge().reject(...args),
        },
        cancelNative: async (generation) => {
          const result = await abortStream(generation);
          if (!result.success || result.persistenceFailed)
            throw new Error('VOICE_CANCEL_UNCONFIRMED');
        },
        onError: (error) => fail(error, 'native'),
        timeoutMs: OPERATION_TIMEOUT_MS,
        onRequestActive: (requestId, clearedRequestId) =>
          media?.setActiveRequestId(requestId, clearedRequestId),
      });
      requests.setNativeReady(nativeSubmissionReady.current);
      nativeRequests.current = requests;
      const api = createVoiceApi(OPERATION_TIMEOUT_MS);
      const handoffMedia =
        handoff &&
        createHandoffMedia({
          requestId: handoff.requestId,
          timeoutMs: OPERATION_TIMEOUT_MS,
          onClose: () => {
            void end();
          },
          createParent: (grant, bound, events) => {
            if (handoff.signal.aborted || !admissionExpiry)
              throw new Error('VOICE_SESSION_ENDED');
            parent = createVoiceHandoffParent({
              child: handoff.child,
              grant: {
                voiceSessionId: grant.sessionId,
                conversationId: bound.conversationId,
                expiresAt: new Date(admissionExpiry).toISOString(),
                serverUrl: grant.serverUrl,
                participantToken: grant.token,
              },
              onTurn: async (request) => {
                if (owned?.getState() === 'starting' && handoffSessionReady) {
                  try {
                    await handoffSessionReady;
                  } catch {
                    return;
                  }
                }
                if (earlyCancelledTurns.delete(request.request_id)) return;
                if (owned?.getState() !== 'ready') {
                  await getBridge().reject(request.request_id, 'PLATFORM_UNAVAILABLE');
                  return;
                }
                await requests.onTurn(request);
              },
              onCancel: async (requestId) => {
                if (owned?.getState() === 'starting') earlyCancelledTurns.add(requestId);
                await requests.onCancel(requestId);
              },
              ...events,
              onMediaError: () => {
                events.onMediaError();
                fail(new Error('VOICE_MEDIA_DEVICE_FAILED'), 'media');
              },
              onSessionError: () => {
                events.onSessionError();
                fail(new Error('VOICE_HANDOFF_SESSION_FAILED'), 'bridge');
              },
            });
            handoffParent.current = parent;
            return {
              stop: (id) => parent!.stop(id),
              grantRequest: (id) => {
                if (handoff.signal.aborted) return false;
                const granted = parent!.grantRequest(id);
                if (granted) handoff.delivered();
                return granted;
              },
            };
          },
        });
      const ports = handoffMedia?.ports ?? media!.ports;
      owned = createVoiceSession(
        context,
        {
          ...api,
          create: handoff
            ? async (...args) => {
                const admission = await api.create(...args);
                admissionExpiry = admission.expiresAt;
                return admission;
              }
            : api.create,
          ...ports,
          ...(handoff ? { closeServerConcurrently: true } : {}),
          ready: async (signal) => {
            try {
              await ports.ready(signal);
            } catch (error) {
              // Surface readiness failure before createVoiceSession finishes its
              // awaited admission/media cleanup, so the composer stops looking live.
              fail(error, 'session');
              throw error;
            }
          },
          stopNative: requests.close,
        },
        OPERATION_TIMEOUT_MS,
        (entry) => {
          if (!entry.voice_session_id) return;
          persistVoiceEvent({
            ...entry,
            voice_session_id: entry.voice_session_id,
            conversation_id: context.conversationId,
          });
        },
        (error) => fail(error, 'session'),
      );
      session.current = owned;
      if (handoff) {
        const cancel = () => {
          void owned!.close().catch((error) => fail(error, 'cleanup'));
        };
        handoff.signal.addEventListener('abort', cancel, { once: true });
        if (handoff.signal.aborted) cancel();
      }
      const startup = owned.start();
      if (handoff) handoffSessionReady = startup;
      await startup;
      if (session.current === owned) {
        if (audio.current && !audio.current.paused) {
          setState('speaking');
          setStatus(localize('com_ui_voice_speaking'));
        } else {
          setState('ready');
          setStatus(localize('com_ui_voice_listening'));
        }
      }
    } catch (error) {
      if (!owned || (owned.getState() !== 'closing' && owned.getState() !== 'closed'))
        fail(error, 'session');
    }
  }, [context, nativeBusy, index, localize, notifyFailure, recordingTest, recordingFile, end]);
  useLayoutEffect(() => {
    const child = handoffOpen ? handoffFrame.current?.contentWindow : undefined;
    if (!child || !handoffUrl || !context) return;
    const gate = createVoiceHandoffStartGate({
      child,
      onRequest: (requestId, signal) =>
        new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(new Error('VOICE_SESSION_ENDED'));
            return;
          }
          signal.addEventListener('abort', () => reject(new Error('VOICE_SESSION_ENDED')), {
            once: true,
          });
          void start({ child, requestId, signal, delivered: resolve }).then(() => {
            reject(new Error('VOICE_SESSION_ENDED'));
          }, reject);
        }),
      onCancel: () => {
        void end();
      },
    });
    handoffGate.current = gate;
    return () => {
      gate.dispose();
      if (handoffGate.current === gate) handoffGate.current = undefined;
      const parent = handoffParent.current;
      const owned = session.current;
      if (parent) {
        void (owned ? owned.close() : Promise.resolve())
          .finally(() => {
            parent.dispose();
            if (handoffParent.current === parent) handoffParent.current = undefined;
          })
          .catch((error) => logVoiceFailure('cleanup', error));
      }
    };
  }, [handoffOpen, handoffUrl, contextKey, start, end]);
  const bootstrap = async () => {
    if (
      !canBootstrap ||
      !user?.id ||
      !groupId ||
      !conversation ||
      bootstrapAbort.current ||
      nativeBusy
    )
      return;
    const principalId = user.id;
    const identity = bootstrapIdentity;
    const controller = new AbortController();
    const bootstrapRequestId = crypto.randomUUID();
    bootstrapAbort.current = controller;
    requestIdentity.current = identity;
    setBootstrapping(true);
    setState('starting');
    setStatus(localize('com_ui_voice_preparing'));
    try {
      const saved = await bootstrapVoiceConversation(
        conversation.endpoint as EModelEndpoint.agents | EModelEndpoint.openAI,
        conversation.endpoint === EModelEndpoint.agents
          ? (conversation.agent_id ?? undefined)
          : undefined,
        voiceModel!,
        groupId,
        bootstrapRequestId,
        controller.signal,
      );
      if (controller.signal.aborted || identity !== currentBootstrapIdentity.current) return;
      armVoiceBootstrap(
        principalId,
        groupId,
        saved.conversationId,
        saved.agent_id ?? null,
        saved.model,
        saved.endpoint,
      );
      setConversation({ ...conversation, ...saved });
      navigate(`/c/${saved.conversationId}`);
    } catch (error) {
      if (!controller.signal.aborted) {
        logVoiceFailure('bootstrap', error, {
          failure_scope: 'unscoped',
          session_state: 'starting',
          notice_decision: 'shown_no_session',
          request_id: bootstrapRequestId,
        });
        clearVoiceBootstrap();
        setEnabled(false);
        setState('failed');
        const message = localize('com_ui_voice_prepare_failed');
        setStatus(message);
        notifyFailure(message);
      }
    } finally {
      if (bootstrapAbort.current === controller) {
        bootstrapAbort.current = undefined;
        requestIdentity.current = undefined;
      }
      setBootstrapping(false);
    }
  };
  useEffect(() => {
    if (
      context &&
      !bootstrapping &&
      !nativeBusy &&
      !session.current &&
      consumeVoiceBootstrap(
        context.principalId,
        context.groupId,
        context.conversationId,
        context.agentId,
        context.model,
        context.endpoint,
      )
    ) {
      setEnabled(true);
      if (handoffUrl) setHandoffOpen(true);
      else void start();
    }
  }, [context, bootstrapping, nativeBusy, start, handoffUrl]);
  useEffect(() => {
    const id = conversation?.conversationId;
    if (!id) return;
    const expiresAt = pendingVoiceBootstrap(id);
    if (!expiresAt) return;
    if (boundRoom.error || (boundRoom.data && boundRoom.data.state !== 'READY')) {
      clearVoiceBootstrap();
      setEnabled(false);
      setState('failed');
      const message = localize('com_ui_voice_group_unverified');
      setStatus(message);
      notifyFailure(message);
      return;
    }
    const timer = window.setTimeout(
      () => {
        if (pendingVoiceBootstrap(id)) {
          clearVoiceBootstrap();
          setEnabled(false);
          setState('failed');
          const message = localize('com_ui_voice_group_timeout');
          setStatus(message);
          notifyFailure(message);
        }
      },
      Math.max(0, expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [conversation?.conversationId, boundRoom.data, boundRoom.error, localize, notifyFailure]);
  // A failed session is no longer an active call, even while asynchronous cleanup
  // is still releasing its server admission or media resources. Keeping `active`
  // true during that gap leaves the composer button looking live after timeout.
  const active =
    (state === 'starting' || state === 'ready' || state === 'speaking' || state === 'closing') &&
    session.current != null &&
    !mediaReleased;
  const unavailableReason = ((): VoiceControls['unavailableReason'] => {
    if (user?.provider !== 'leaf') return 'com_ui_voice_requires_leaf';
    if (lifecycle?.context.locked) return 'com_ui_voice_session_locked';
    if (!groupId) return 'com_ui_voice_requires_group';
    if (!conversation?.conversationId || (conversation.conversationId === 'new' && !canBootstrap))
      return 'com_ui_voice_requires_saved_chat';
    if (
      !voiceModel ||
      (conversation.endpoint !== EModelEndpoint.openAI &&
        (conversation.endpoint !== EModelEndpoint.agents || !conversation.agent_id))
    )
      return 'com_ui_voice_requires_agent';
    if (nativeBusy) return 'com_ui_voice_native_busy';
    return undefined;
  })();
  const controls: VoiceControls = {
    active,
    enabled,
    listening: state === 'ready' || state === 'speaking',
    available: (!!context || !!canBootstrap) && !nativeBusy,
    busy: state === 'closing' || bootstrapping || failureCleanupPending,
    status,
    unavailableReason,
    setNativeBusy,
    toggle: () => {
      if (session.current) {
        void end();
        return;
      }
      if (!enabled && !context && canBootstrap) {
        void bootstrap();
        return;
      }
      if (!enabled && (!context || nativeBusy)) return;
      if (enabled) {
        setEnabled(false);
        if (session.current || handoffOpen) void end();
      } else {
        setEnabled(true);
        if (handoffUrl) setHandoffOpen(true);
        else void start();
      }
    },
    toggleConversation: () => {
      if (session.current || handoffOpen) void end();
      else if (context) {
        setEnabled(true);
        if (handoffUrl) setHandoffOpen(true);
        else void start();
      } else if (canBootstrap) {
        setEnabled(true);
        void bootstrap();
      }
    },
  };
  useLayoutEffect(() => {
    if (index === 0) publishPrimaryVoice(primaryOwner.current, controls);
  });
  useLayoutEffect(() => {
    const owner = primaryOwner.current;
    return () => removePrimaryVoice(owner);
  }, [index, contextKey]);
  return (
    <Context.Provider value={controls}>
      {recordingTest && (
        <div className="bg-surface-primary text-text-secondary absolute inset-x-0 bottom-full z-10 flex max-h-[40vh] min-w-0 flex-wrap items-center gap-2 overflow-auto px-4 text-sm">
          <label className="max-w-full min-w-0 break-words">
            {localize('com_ui_voice_recording_test')}
            <input
              type="file"
              className="max-w-full"
              accept="audio/*"
              disabled={state === 'starting' || active || state === 'closing'}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) {
                  setRecordingFile(undefined);
                  return;
                }
                if (!file.type.startsWith('audio/') || file.size === 0) {
                  setRecordingFile(undefined);
                  logVoiceFailure('media', new Error('VOICE_RECORDING_INVALID'));
                  const message = localize('com_ui_voice_failed');
                  setStatus(message);
                  notifyFailure(message);
                  return;
                }
                setRecordingFile(file);
              }}
            />
          </label>
          {recordingFile && (
            <span className="max-w-full min-w-0 truncate">{recordingFile.name}</span>
          )}
          <Button
            variant="outline"
            disabled={state !== 'ready' || !recordingFile}
            onClick={() => {
              void recordingRoom.current?.playRecording().catch((error) => {
                logVoiceFailure('media', error);
                const message = localize('com_ui_voice_failed');
                setStatus(message);
                notifyFailure(message);
              });
            }}
          >
            {localize('com_ui_voice_recording_play')}
          </Button>
          <VoiceOutputCapture audio={audio} ready={state === 'ready'} />
        </div>
      )}
      {children}
      {handoffOpen && handoffUrl && (
        <div className="bg-surface-primary fixed inset-4 z-50 flex flex-col">
          <Button
            onClick={() => void end()}
            aria-label={localize('com_ui_voice_end')}
          >
            {localize('com_ui_voice_end')}
          </Button>
          <iframe
            ref={handoffFrame}
            title={localize('com_ui_voice_start')}
            src={handoffUrl}
            allow="microphone; autoplay"
            className="size-full"
          />
        </div>
      )}
      {/* The native chat renders the streamed answer as the accessible text transcript. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={audio} autoPlay />
      {(state === 'starting' || state === 'ready' || state === 'speaking' || state === 'closing') &&
        !failureNotice && (
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {status}
          </p>
        )}
      {failureNotice &&
        createPortal(
          <div className="fixed inset-x-4 top-4 z-50 sm:left-auto sm:w-80">
            <Alert variant="error">
              <div className="relative pr-12">
                {failureNotice.message}
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-1 right-1"
                  aria-label={localize('com_ui_voice_notification_dismiss')}
                  onClick={() => setFailureNotice(undefined)}
                >
                  <X aria-hidden="true" className="size-4" />
                </Button>
              </div>
            </Alert>
          </div>,
          document.body,
        )}
    </Context.Provider>
  );
}
