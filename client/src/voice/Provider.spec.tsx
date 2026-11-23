/** @jest-environment-options {"url":"http://127.0.0.1:33090/"} */
/* eslint-disable i18next/no-literal-string -- These labels belong to the controlled test harness. */
import { useLayoutEffect } from 'react';
import { RecoilRoot } from 'recoil';
import { ContentTypes } from 'librechat-data-provider';
import { VoiceTurnError } from '@leaf/voice-text-bridge';
import { EModelEndpoint, QueryKeys } from 'librechat-data-provider';
import { Provider as JotaiProvider, createStore, useAtom } from 'jotai';
import { isSubmittingFamily, submissionByIndex } from '@librechat/chat/react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';
import type { Hooks } from '@leaf/voice-text-bridge';
import type { VoiceCaptionPorts } from './transcription';
import {
  acknowledgeNativeVoiceStart,
  acknowledgeNativeVoiceAnswer,
  forwardNativeVoice,
  finishNativeVoice,
} from './native';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import { NaturalVoiceProvider, useNaturalVoice } from './Provider';
import mockTranslations from '~/locales/en/translation.json';
import useChatFunctions from '~/hooks/Chat/useChatFunctions';
import NaturalVoiceButton from './Button';
import * as handoff from './handoff';
import * as voiceRequests from './requests';
import { createVoiceRoom } from './room';
import VoiceSettings from './Settings';
import store from '~/store';

let mockConversation: {
  conversationId: string;
  agent_id: string;
  model: string;
  endpoint: string;
  spec?: string;
} = {
  conversationId: '11111111-1111-4111-8111-111111111111',
  agent_id: 'agent',
  model: 'model',
  endpoint: 'agents',
};
let mockUserId = 'user';
let mockBoundGroup = '764';
let mockBoundError = false;
let mockBoundFetching = false;
let mockIsSubmitting = false;
let mockRealChat = false;
let mockRecordingTest = false;
let mockAgentQuery: {
  data?: { id: string; model?: string };
  isLoading: boolean;
  isError: boolean;
} = {
  isLoading: false,
  isError: false,
};
let mockNativeRelease: (messages: TMessage[]) => void;
const mockNativeSubmissions = jest.fn();

function useMockNativeChat() {
  const client = useQueryClient();
  const [isSubmitting, setIsSubmitting] = useAtom(isSubmittingFamily(42));
  const [submission, setSubmission] = useAtom(submissionByIndex(42));
  const key = [QueryKeys.messages, mockConversation.conversationId];
  const { data } = useQuery<TMessage[]>(key, { enabled: false });
  const native = useChatFunctions({
    index: 42,
    isSubmitting,
    conversation: {
      ...mockConversation,
      endpoint: EModelEndpoint.agents,
      title: null,
      createdAt: '2026-10-11T00:00:00.000Z',
      updatedAt: '2026-10-11T00:00:00.000Z',
    },
    setConversation: mockSetConversation,
    latestMessage: data?.at(-1) ?? null,
    getMessages: (id) => client.getQueryData([QueryKeys.messages, id]),
    setMessages: (messages) => client.setQueryData(key, messages),
    setSubmission,
  });
  mockNativeRelease = (messages) => {
    client.setQueryData(key, messages);
    setIsSubmitting(false);
  };
  useLayoutEffect(() => {
    if (submission) mockNativeSubmissions(submission);
  }, [submission]);
  return {
    ...native,
    conversation: mockConversation,
    setConversation: mockSetConversation,
    isSubmitting,
  };
}
const mockNativeChat = useMockNativeChat;
const mockAbortStream = jest.fn();
const mockAsk = jest.fn();
const mockNavigate = jest.fn();
const mockSetConversation = jest.fn();
const mockBootstrap = jest.fn();
const mockArmBootstrap = jest.fn();
const mockConsumeBootstrap = jest.fn(() => false);
const mockCreate = jest.fn();
const mockPersistVoiceEvent = jest.fn();
const mockHoldRoomRefresh = jest.fn(
  (_queryClient: object, _accountId: string, _conversationId: string) => jest.fn(),
);
const mockJoin = jest.fn();
const mockClose = jest.fn();
const mockConnect = jest.fn();
const mockReady = jest.fn();
const mockMicrophone = jest.fn();
const mockDispose = jest.fn();
const mockFlushDiagnostics = jest.fn();
let mockHooks: Hooks;
let mockCaptionPorts: VoiceCaptionPorts;
let mockRecordingFile: File | undefined;
const mockBridge = {
  accept: jest.fn().mockResolvedValue(undefined),
  delta: jest.fn().mockResolvedValue(undefined),
  complete: jest.fn().mockResolvedValue(undefined),
  fail: jest.fn().mockResolvedValue(undefined),
  reject: jest.fn().mockResolvedValue(undefined),
};
jest.mock('~/data-provider/Agents', () => ({
  useGetAgentByIdQuery: () => mockAgentQuery,
}));
jest.mock('./mode', () => ({
  isVoiceRecordingTestConversation: (conversationId?: string) =>
    mockRecordingTest && conversationId === mockConversation.conversationId,
}));
jest.mock('./journal', () => ({
  persistVoiceEvent: (...args: unknown[]) => mockPersistVoiceEvent(...args),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: null }),
  useLocalize: () =>
    jest
      .requireActual<typeof import('react')>('react')
      .useCallback(
        (key: keyof typeof mockTranslations, options?: Record<string, string>) =>
          Object.entries(options ?? {}).reduce(
            (value, [name, replacement]) => value.replaceAll(`{{${name}}}`, replacement),
            mockTranslations[key],
          ),
        [],
      ),
}));
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));
jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => ({ user: { id: mockUserId, provider: 'leaf' } }),
}));
jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () =>
    mockRealChat
      ? mockNativeChat()
      : {
          conversation: mockConversation,
          setConversation: mockSetConversation,
          ask: mockAsk,
          isSubmitting: mockIsSubmitting,
          submissionReady: !mockIsSubmitting,
          canSubmit: () => !mockIsSubmitting,
        },
}));
jest.mock('~/data-provider/SSE/mutations', () => ({
  abortStream: (...args: unknown[]) => mockAbortStream(...args),
}));
jest.mock('./bootstrap', () => ({
  bootstrapVoiceConversation: (...args: unknown[]) => mockBootstrap(...args),
  armVoiceBootstrap: (...args: unknown[]) => mockArmBootstrap(...args),
  consumeVoiceBootstrap: () => mockConsumeBootstrap(),
  pendingVoiceBootstrap: () => undefined,
  clearVoiceBootstrap: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      locked: false,
      data: {
        accountId: mockUserId,
        room: null,
        cacheMaxAgeMs: 3600000,
        sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
        groups: [
          {
            groupId: mockBoundGroup,
            name: 'Group',
            roles: [],
            state: 'FRESH',
            lastError: null,
            snapshot: {
              version: '1',
              payloadHash: 'fixture',
              capturedAt: new Date().toISOString(),
              payload: '{}',
            },
          },
        ],
      },
    },
  }),
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  holdLeafConversationRoomRefresh: (
    queryClient: object,
    accountId: string,
    conversationId: string,
  ) => mockHoldRoomRefresh(queryClient, accountId, conversationId),
  useLeafConversationRoom: () => ({
    data: { type: 'single', groupIds: [mockBoundGroup], state: 'READY' },
    error: mockBoundError,
    isLoading: false,
    isFetching: mockBoundFetching,
  }),
}));
jest.mock('~/data-provider/Leaf/requestRoom', () => ({
  getLeafRequestRoom: () => ({ type: 'single', groupIds: [mockBoundGroup] }),
}));
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () =>
    mockRealChat ? jest.requireActual('@tanstack/react-query').useQueryClient() : {},
}));
jest.mock('~/hooks/Files/useSetFilesToDelete', () => () => jest.fn());
jest.mock('~/hooks/Conversations/useGetSender', () => () => () => 'Assistant');
jest.mock('~/hooks/Input/useUserKey', () => () => ({ getExpiry: () => undefined }));
jest.mock('./api', () => ({
  createVoiceApi: () => ({ create: mockCreate, join: mockJoin, close: mockClose }),
}));
jest.mock('./room', () => ({
  createVoiceRoom: jest.fn(
    (
      _audio: HTMLAudioElement,
      hooks: Hooks,
      _timeout: number,
      _make: object,
      _failure: object,
      captions: VoiceCaptionPorts,
      recordingFile?: File,
    ) => {
      mockHooks = hooks;
      mockCaptionPorts = captions;
      mockRecordingFile = recordingFile;
      return {
        ports: {
          connect: mockConnect,
          ready: mockReady,
          startMicrophone: mockMicrophone,
          disposeMedia: mockDispose,
          flushDiagnostics: mockFlushDiagnostics,
        },
        getBridge: () => mockBridge,
        setActiveRequestId: jest.fn(),
      };
    },
  ),
}));

function Controls() {
  const voice = useNaturalVoice();
  return (
    <>
      <NaturalVoiceButton />
      <button onClick={voice?.toggle}>Toggle</button>
      <button onClick={() => voice?.setNativeBusy(true)}>Native busy</button>
      <output>{voice?.active ? 'Waveform mode' : 'Microphone mode'}</output>
      <output data-testid="voice-enabled">{String(voice?.enabled)}</output>
      {mockRecordingTest && <output>{voice?.status}</output>}
    </>
  );
}
beforeEach(() => {
  delete process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL;
  mockRecordingFile = undefined;
  mockRecordingTest = false;
  mockRealChat = false;
  mockUserId = 'user';
  mockNativeSubmissions.mockReset();
  jest.clearAllMocks();
  mockBoundGroup = '764';
  mockBoundError = false;
  mockBoundFetching = false;
  mockIsSubmitting = false;
  mockAsk.mockReset();
  mockAbortStream.mockReset();
  mockConsumeBootstrap.mockReturnValue(false);
  mockConversation.conversationId = '11111111-1111-4111-8111-111111111111';
  mockConversation.endpoint = 'agents';
  mockConversation.agent_id = 'agent';
  mockConversation.model = 'model';
  mockCreate.mockImplementation(async (context, _signal, requestId) => ({
    sessionId: 'session',
    requestId,
    contextRef: context.conversationId,
    expiresAt: Date.now() + 60000,
  }));
  mockJoin.mockImplementation(async () => ({
    sessionId: 'session',
    contextRef: mockConversation.conversationId,
    serverUrl: 'wss://test.invalid',
    token: 'fixture',
  }));
  for (const operation of [
    mockClose,
    mockConnect,
    mockReady,
    mockMicrophone,
    mockDispose,
    mockFlushDiagnostics,
  ])
    operation.mockResolvedValue(undefined);
});

it('uses the current platform model for a saved LEAF assistant without a stored model', async () => {
  const original = mockConversation;
  mockConversation = { ...original, model: '', spec: 'leaf-assistant' };
  const settings = {
    ...defaultChatSettings,
    config: {
      ...defaultChatSettings.config,
      modelSpecs: [{ name: 'leaf-assistant', label: 'LEAF', preset: { model: 'platform-model' } }],
    },
  };
  try {
    const view = render(
      <ChatSettingsContext.Provider value={settings}>
        <NaturalVoiceProvider index={44}>
          <Controls />
        </NaturalVoiceProvider>
      </ChatSettingsContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeEnabled();
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate.mock.calls[0][0].model).toBe('platform-model');
    view.unmount();
  } finally {
    mockConversation = original;
  }
});

it('keeps voice unavailable when neither the conversation nor platform has a model', () => {
  const original = mockConversation;
  mockConversation = { ...original, model: '', spec: 'leaf-assistant' };
  try {
    const view = render(
      <NaturalVoiceProvider index={44}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeDisabled();
    view.unmount();
  } finally {
    mockConversation = original;
  }
});

it('uses the resolved model of the conversation agent when no model is saved', async () => {
  const original = mockConversation;
  mockConversation = { ...original, model: '', spec: 'leaf-assistant' };
  mockAgentQuery = {
    data: { id: 'agent', model: 'agent-model' },
    isLoading: false,
    isError: false,
  };
  try {
    const view = render(
      <NaturalVoiceProvider index={44}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeEnabled();
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate.mock.calls[0][0].model).toBe('agent-model');
    view.unmount();
  } finally {
    mockConversation = original;
    mockAgentQuery = { isLoading: false, isError: false };
  }
});

it.each([
  { data: { id: 'agent', model: 'agent-model' }, isLoading: true, isError: false },
  { data: { id: 'other-agent', model: 'other-model' }, isLoading: false, isError: false },
  { data: { id: 'agent' }, isLoading: false, isError: false },
  { data: { id: 'agent', model: 'agent-model' }, isLoading: false, isError: true },
])('keeps voice disabled until the matching agent model is available', (agentState) => {
  const original = mockConversation;
  mockConversation = { ...original, model: '', spec: 'leaf-assistant' };
  mockAgentQuery = agentState;
  try {
    const view = render(
      <NaturalVoiceProvider index={44}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeDisabled();
    view.unmount();
  } finally {
    mockConversation = original;
    mockAgentQuery = { isLoading: false, isError: false };
  }
});

it('allows explicit reconnect after diagnostics fail only when native, media and admission are released', async () => {
  render(
    <NaturalVoiceProvider index={44}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(1));
  mockFlushDiagnostics.mockRejectedValueOnce(new Error('VOICE_JOURNAL_FLUSH_INCOMPLETE'));
  fireEvent.click(screen.getByText('Toggle'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    mockTranslations.com_ui_voice_cleanup_failed,
  );
  expect(mockClose).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(2));
  expect(mockCreate).toHaveBeenCalledTimes(2);
  expect(mockClose).toHaveBeenCalledTimes(1);
});
describe('long-answer recording selection', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  it('keeps recording controls out of the composer layout while retaining the chat input', () => {
    mockRecordingTest = true;
    render(
      <NaturalVoiceProvider index={36}>
        <textarea aria-label="Message input" />
      </NaturalVoiceProvider>,
    );
    const controls = screen.getByText(/Internal voice test/).parentElement;
    expect(controls).toHaveClass('absolute', 'bottom-full', 'overflow-auto');
    expect(screen.getByRole('textbox', { name: 'Message input' })).toBeVisible();
  });
  it('does not expose internal recording controls in ordinary microphone mode', () => {
    render(
      <NaturalVoiceProvider index={36}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    expect(screen.queryByText(/Internal voice test/)).toBeNull();
  });
  it('uses a user-selected synthetic fixture without starting a call, then passes it to the existing room', async () => {
    mockRecordingTest = true;
    const file = new File(['test audio'], 'voice-long-sequence.wav', { type: 'audio/wav' });
    render(
      <NaturalVoiceProvider index={36}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.change(screen.getByLabelText(/Internal voice test/), {
      target: { files: [file] },
    });
    await screen.findByText('voice-long-sequence.wav');
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockMicrophone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockRecordingFile?.name).toBe('voice-long-sequence.wav');
    expect(mockRecordingFile?.size).toBe(file.size);
  });
  it.each([
    new File(['not audio'], 'response.html', { type: 'text/html' }),
    new File([], 'empty.wav', { type: 'audio/wav' }),
  ])('rejects an invalid recording file', async (file) => {
    mockRecordingTest = true;
    render(
      <NaturalVoiceProvider index={36}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.change(screen.getByLabelText(/Internal voice test/), {
      target: { files: [file] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/Voice failed/);
    expect(screen.queryByText(file.name)).toBeNull();
    fireEvent.click(screen.getByText('Toggle'));
    await screen.findByText(mockTranslations.com_ui_voice_recording_required);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
it('does not open a room or physical microphone when recording mode has no selected file', async () => {
  mockRecordingTest = true;
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByText(mockTranslations.com_ui_voice_recording_required)).toBeVisible(),
  );
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockConnect).not.toHaveBeenCalled();
  expect(mockMicrophone).not.toHaveBeenCalled();
  expect(screen.getByText('Microphone mode')).toBeVisible();
});
it('uses the saved conversation Group instead of the unrelated account selection', async () => {
  mockBoundGroup = '765';
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  expect(mockCreate.mock.calls[0][0].groupId).toBe('765');
});
it('keeps an active voice session during a background Group refetch', async () => {
  const view = render(
    <NaturalVoiceProvider index={37}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );

  mockBoundFetching = true;
  view.rerender(
    <NaturalVoiceProvider index={37}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(mockClose).not.toHaveBeenCalled();
});
it('closes an active voice session when the Group access recheck fails', async () => {
  const view = render(
    <NaturalVoiceProvider index={39}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );

  mockBoundError = true;
  view.rerender(
    <NaturalVoiceProvider index={39}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
});
it('blocks a failed saved-room read without substituting the account selection', () => {
  mockBoundError = true;
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeDisabled();
  expect(mockCreate).not.toHaveBeenCalled();
});
it('offers new-chat bootstrap without opening capture before the user clicks', () => {
  mockConversation.conversationId = 'new';
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeEnabled();
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('persists a new chat on explicit click before routing, without opening the microphone yet', async () => {
  mockConversation.conversationId = 'new';
  mockBootstrap.mockResolvedValue({
    conversationId: '22222222-2222-4222-8222-222222222222',
    agent_id: 'agent',
    model: 'model',
    endpoint: 'agents',
  });
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(mockNavigate).toHaveBeenCalledWith('/c/22222222-2222-4222-8222-222222222222'),
  );
  expect(mockSetConversation).toHaveBeenCalled();
  expect(mockArmBootstrap).toHaveBeenCalledWith(
    'user',
    '764',
    '22222222-2222-4222-8222-222222222222',
    'agent',
    'model',
    'agents',
  );
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('clears the temporary enabled state when new-chat voice bootstrap fails', async () => {
  mockConversation.conversationId = 'new';
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockBootstrap.mockRejectedValueOnce(new Error('VOICE_BOOTSTRAP_UNAVAILABLE'));
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false');
  fireEvent.click(screen.getByRole('button', { name: 'Start voice conversation' }));
  await waitFor(() => expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false'));
  expect(mockMicrophone).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(mockTranslations.com_ui_voice_prepare_failed);
  const [message, payload] = errorLog.mock.calls[0];
  const bootstrapCall = mockBootstrap.mock.calls[0];
  const requestId = bootstrapCall[4];
  expect(message).toBe('[NaturalVoice] Voice failed');
  expect(bootstrapCall).toEqual([
    EModelEndpoint.agents,
    'agent',
    'model',
    '764',
    expect.stringMatching(/^[0-9a-f-]{36}$/i),
    expect.any(AbortSignal),
  ]);
  expect(JSON.parse(payload as string)).toEqual({
    timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    phase: 'bootstrap',
    error_code: 'VOICE_BOOTSTRAP_UNAVAILABLE',
    failure_scope: 'unscoped',
    session_state: 'starting',
    notice_decision: 'shown_no_session',
    request_id: requestId,
    error_type: 'Error',
  });
  expect(screen.getByRole('alert')).not.toHaveTextContent('VOICE_BOOTSTRAP_UNAVAILABLE');
  errorLog.mockRestore();
});
it('bootstraps the configured OpenAI model without inventing an Agent', async () => {
  mockConversation.conversationId = 'new';
  mockConversation.endpoint = 'openAI';
  mockConversation.agent_id = '';
  mockBootstrap.mockResolvedValue({
    conversationId: '44444444-4444-4444-8444-444444444444',
    model: 'model',
    endpoint: 'openAI',
  });
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
  expect(mockBootstrap).toHaveBeenCalledWith(
    'openAI',
    undefined,
    'model',
    '764',
    expect.stringMatching(/^[0-9a-f-]{36}$/i),
    expect.any(AbortSignal),
  );
  expect(mockArmBootstrap).toHaveBeenCalledWith(
    'user',
    '764',
    '44444444-4444-4444-8444-444444444444',
    null,
    'model',
    'openAI',
  );
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('ignores a late bootstrap response after the selected Group changes', async () => {
  mockConversation.conversationId = 'new';
  let resolve: (value: unknown) => void = () => {};
  mockBootstrap.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockBootstrap).toHaveBeenCalledTimes(1));
  mockBoundGroup = '765';
  view.rerender(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  await act(async () => {
    resolve({
      conversationId: '33333333-3333-4333-8333-333333333333',
      agent_id: 'agent',
      model: 'model',
      endpoint: 'agents',
    });
  });
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('explains why native capture blocks natural voice rather than reporting disconnection', () => {
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Native busy'));
  expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeDisabled();
  expect(mockCreate).not.toHaveBeenCalled();
});
it('ends natural voice when native dictation takes ownership of capture', async () => {
  render(
    <NaturalVoiceProvider index={47}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByText('Native busy'));

  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
  await waitFor(() => expect(screen.getByText('Microphone mode')).toBeVisible());
});
it('returns to the original microphone when End closes the voice session', async () => {
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  const end = screen.getByRole('button', { name: 'End voice conversation' });
  expect(screen.getByTestId('voice-enabled')).toHaveTextContent('true');
  expect(end).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(end);
  await waitFor(() => {
    expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false');
    expect(screen.getByText('Microphone mode')).toBeVisible();
  });
  expect(screen.queryByRole('button', { name: 'Start voice conversation' })).toBeVisible();
});

it('reports connection startup failures after session cleanup starts', async () => {
  mockConnect.mockRejectedValueOnce(new Error('VOICE_TEST_CONNECT_FAILED'));
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  fireEvent.click(screen.getByText('Toggle'));

  expect(await screen.findByRole('alert')).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
  expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false');
  expect(screen.getByText('Microphone mode')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start voice conversation' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

it('turns the voice button off immediately when readiness times out while cleanup is pending', async () => {
  let finishClose: (() => void) | undefined;
  mockReady.mockRejectedValueOnce(new Error('VOICE_READY_TIMEOUT'));
  mockClose.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishClose = resolve;
      }),
  );
  render(
    <NaturalVoiceProvider index={36}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  fireEvent.click(screen.getByText('Toggle'));

  await waitFor(() => expect(mockReady).toHaveBeenCalledTimes(1));
  expect(await screen.findByRole('alert')).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  expect(screen.getByText('Microphone mode')).toBeVisible();
  const start = screen.getByRole('button', { name: 'Start voice conversation' });
  expect(start).toBeDisabled();
  expect(start).toHaveAttribute('aria-pressed', 'false');
  expect(mockClose).toHaveBeenCalledWith('session');

  await act(async () => finishClose?.());

  expect(start).toBeEnabled();
});

it('retries failed voice cleanup before creating another session', async () => {
  mockReady.mockRejectedValueOnce(new Error('VOICE_READY_TIMEOUT'));
  mockClose.mockRejectedValueOnce(new Error('close failed'));
  render(
    <NaturalVoiceProvider index={37}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  fireEvent.click(screen.getByText('Toggle'));

  expect(await screen.findByText(mockTranslations.com_ui_voice_cleanup_failed)).toBeVisible();
  const start = screen.getByRole('button', { name: 'Start voice conversation' });
  expect(start).toBeEnabled();
  fireEvent.click(start);

  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(2));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Start voice conversation' }));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(1));
  expect(mockCreate).toHaveBeenCalledTimes(2);
});

it.each(['server', 'media'])(
  'keeps voice inactive after %s cleanup fails and never starts a second capture',
  async (failure) => {
    render(
      <NaturalVoiceProvider index={41}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(screen.getByTestId('voice-enabled')).toHaveTextContent('true'));
    if (failure === 'server') mockClose.mockRejectedValue(new Error('close failed'));
    else mockDispose.mockRejectedValue(new Error('dispose failed'));
    fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      mockTranslations.com_ui_voice_cleanup_failed,
    );
    expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false');
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByText('Microphone mode')).toBeVisible();
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false'));
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockMicrophone).toHaveBeenCalledTimes(1);
  },
);
it('manages voice access outside user settings and removes the start control when ChatForm unmounts', async () => {
  const tree = (withChat: boolean) => (
    <>
      <aside>
        <VoiceSettings />
      </aside>
      {withChat && (
        <main>
          <NaturalVoiceProvider index={0}>
            <Controls />
          </NaturalVoiceProvider>
        </main>
      )}
    </>
  );
  const view = render(tree(true));
  expect(screen.getByText(mockTranslations.com_ui_voice_engine_locked)).toBeVisible();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  const start = screen.getByRole('button', { name: 'Start voice conversation' });
  expect(start).toBeEnabled();
  fireEvent.click(start);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeVisible(),
  );
  expect(mockClose).toHaveBeenCalledWith('session');
  view.rerender(tree(false));
  expect(screen.queryByRole('button', { name: 'Start voice conversation' })).toBeNull();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(mockCreate).toHaveBeenCalledTimes(1);
});
it('does not auto-start and uses one explicitly started session until End', async () => {
  render(
    <NaturalVoiceProvider index={31}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  expect(mockCreate).not.toHaveBeenCalled();
  expect(screen.getByText('Microphone mode')).toBeVisible();
  fireEvent.click(screen.getByText('Toggle'));
  expect(screen.getByText('Waveform mode')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  expect(mockMicrophone).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(screen.getByText('Microphone mode')).toBeVisible());
  expect(mockClose).toHaveBeenCalledWith('session');
});
it('settles startup when Room setup throws before a session can be created', async () => {
  jest.mocked(createVoiceRoom).mockImplementationOnce(() => {
    throw new Error('room setup failed');
  });
  render(
    <NaturalVoiceProvider index={48}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  fireEvent.click(screen.getByText('Toggle'));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  expect(alert).not.toHaveTextContent('VOICE_UNCLASSIFIED_ERROR');
  expect(alert).not.toHaveTextContent('private upstream payload');
  expect(screen.queryByText('Connecting', { selector: 'p[role="status"]' })).toBeNull();
  expect(screen.getByTestId('voice-enabled')).toHaveTextContent('false');
  expect(mockCreate).not.toHaveBeenCalled();
});
it('announces connecting, listening, speaking, and ending without changing the chat layout', async () => {
  let finishClose!: () => void;
  mockClose.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishClose = resolve;
      }),
  );
  const { container } = render(
    <NaturalVoiceProvider index={43}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  expect(mockCreate.mock.calls[0][0]).toEqual(
    expect.objectContaining({ conversationId: mockConversation.conversationId }),
  );
  await expect(mockCreate.mock.results[0].value).resolves.toEqual(
    expect.objectContaining({ contextRef: mockConversation.conversationId }),
  );
  await waitFor(() => expect(mockJoin).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockConnect).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockReady).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(1));
  const listeningStatus = await screen.findByText('Listening', { selector: 'p[role="status"]' });
  expect(listeningStatus).toHaveAttribute('aria-live', 'polite');
  expect(listeningStatus).toHaveAttribute('aria-atomic', 'true');
  expect(listeningStatus).toHaveClass('sr-only');
  expect(container).toContainElement(listeningStatus);
  const audio = container.querySelector('audio');
  expect(audio).not.toBeNull();
  fireEvent(audio!, new Event('playing'));
  expect(screen.getByText('Speaking', { selector: 'p[role="status"]' })).toHaveClass('sr-only');
  fireEvent(audio!, new Event('ended'));
  expect(screen.getByText('Listening', { selector: 'p[role="status"]' })).toHaveClass('sr-only');

  fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
  expect(screen.getByText('Ending', { selector: 'p[role="status"]' })).toHaveClass('sr-only');
  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
  await act(async () => finishClose());
  await waitFor(() =>
    expect(
      screen.queryByText(/^(Listening|Speaking|Ending)$/, { selector: 'p[role="status"]' }),
    ).not.toBeInTheDocument(),
  );
});
it('does not render live transcription captions in the chat UI', async () => {
  render(
    <NaturalVoiceProvider index={46}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  act(() =>
    mockCaptionPorts.update({
      role: 'user',
      segmentId: 'layout-caption',
      text: 'bounded caption text',
      final: false,
    }),
  );
  expect(screen.queryByText(/Heard: bounded caption text/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Spoken reply:/)).not.toBeInTheDocument();
  expect(document.body.querySelector('.fixed.top-20')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
});
it('lets the user end while the voice connection is still pending', async () => {
  let failConnection!: (error: Error) => void;
  let finishClose!: () => void;
  mockConnect.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        failConnection = reject;
      }),
  );
  mockClose.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishClose = resolve;
      }),
  );
  render(
    <NaturalVoiceProvider index={44}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  expect(screen.getByText('Connecting', { selector: 'p[role="status"]' })).toBeVisible();
  await waitFor(() => expect(mockConnect).toHaveBeenCalledTimes(1));
  const end = screen.getByRole('button', { name: 'End voice conversation' });
  expect(end).toBeEnabled();
  expect(end).toHaveAttribute('title', 'Connecting');
  fireEvent.click(end);
  expect(screen.getByText('Ending', { selector: 'p[role="status"]' })).toBeVisible();
  expect(end).toBeDisabled();

  await act(async () => failConnection(new Error('VOICE_ROOM_OPERATION_ABORTED')));
  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => finishClose());
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'End voice conversation' }),
    ).not.toBeInTheDocument(),
  );
});
it('closes the owned session when the chat changes without auto-starting another', async () => {
  const view = render(
    <NaturalVoiceProvider index={32}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  mockConversation = {
    ...mockConversation,
    conversationId: '22222222-2222-4222-8222-222222222222',
  };
  view.rerender(
    <NaturalVoiceProvider index={32}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  expect(mockCreate).toHaveBeenCalledTimes(1);
});
it('closes the owned session when the authenticated principal changes', async () => {
  const view = render(
    <NaturalVoiceProvider index={32}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );

  mockUserId = 'another-user';
  view.rerender(
    <NaturalVoiceProvider index={32}>
      <Controls />
    </NaturalVoiceProvider>,
  );

  await waitFor(() => {
    expect(mockClose).toHaveBeenCalledWith('session');
    expect(
      screen.queryByRole('button', { name: 'End voice conversation' }),
    ).not.toBeInTheDocument();
  });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockCreate.mock.calls[0][0].principalId).toBe('user');
});
it('refuses to start while the original recorder owns capture', () => {
  render(
    <NaturalVoiceProvider index={33}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Native busy'));
  fireEvent.click(screen.getByText('Toggle'));
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('shows admission failure without opening the microphone', async () => {
  mockCreate.mockRejectedValue(new Error('denied'));
  const { container } = render(
    <NaturalVoiceProvider index={34}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  const failure = await screen.findByRole('alert');
  expect(failure).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  expect(failure.parentElement).toHaveClass('fixed', 'top-4');
  expect(failure.parentElement?.parentElement).toBe(document.body);
  expect(container).not.toContainElement(failure);
  fireEvent.click(
    screen.getByRole('button', { name: mockTranslations.com_ui_voice_notification_dismiss }),
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(mockMicrophone).not.toHaveBeenCalled();
});
it('records a failure notice that has no owned session to close', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.mocked(createVoiceRoom).mockImplementationOnce(() => {
    throw new Error('private setup detail');
  });
  render(
    <NaturalVoiceProvider index={48}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  expect(await screen.findByRole('alert')).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  const failureLog = errorLog.mock.calls.find(([label]) => label === '[NaturalVoice] Voice failed');
  expect(failureLog?.[1]).toContain('"notice_decision":"shown_no_session"');
  expect(failureLog?.[1]).toContain('"failure_scope":"session"');
  expect(failureLog?.[1]).not.toContain('private setup detail');
  expect(mockClose).not.toHaveBeenCalled();
  errorLog.mockRestore();
});
it('keeps the failure notification visible for fifteen seconds', async () => {
  mockCreate.mockRejectedValue(new Error('VOICE_SESSION_NOT_READY'));
  render(
    <NaturalVoiceProvider index={39}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  jest.useFakeTimers();
  try {
    await act(async () => fireEvent.click(screen.getByText('Toggle')));
    expect(screen.getByRole('alert')).toBeVisible();
    act(() => jest.advanceTimersByTime(14999));
    expect(screen.getByRole('alert')).toBeVisible();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
it.each([
  ['VOICE_TRANSCRIPTION_READ_FAILED', 'VOICE_TRANSCRIPTION_READ_FAILED'],
  ['private caption payload', 'VOICE_UNCLASSIFIED_ERROR'],
])(
  'journals caption failure %s without closing the call or inventing a notice',
  async (message, code) => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <NaturalVoiceProvider index={38}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    act(() => mockCaptionPorts.fail(new Error(message)));
    const failureCall = mockPersistVoiceEvent.mock.calls.find(
      ([entry]) => (entry as { event?: string }).event === 'failure.transcription',
    );
    expect(failureCall?.[0]).toMatchObject({
      event: 'failure.transcription',
      failure_phase: 'transcription',
      failure_scope: 'session',
      error_code: code,
      session_state: 'ready',
      voice_session_id: 'session',
      request_id: expect.any(String),
    });
    expect(failureCall?.[0]).not.toHaveProperty('notice_decision');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockClose).not.toHaveBeenCalled();
    expect(JSON.stringify(mockPersistVoiceEvent.mock.calls)).not.toContain(
      'private caption payload',
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('private caption payload');
    errorLog.mockRestore();
  },
);
it('does not attach a released caption callback to a new session', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  render(
    <NaturalVoiceProvider index={38}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(1));
  const previousCaptions = mockCaptionPorts;
  fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Start voice conversation' })).toBeVisible(),
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockMicrophone).toHaveBeenCalledTimes(2));
  mockPersistVoiceEvent.mockClear();
  act(() => previousCaptions.fail(new Error('VOICE_TRANSCRIPTION_READ_FAILED')));
  expect(mockPersistVoiceEvent).not.toHaveBeenCalled();
  expect(mockClose).toHaveBeenCalledTimes(1);
  errorLog.mockRestore();
});
it('journals sanitized bridge failures before close without exposing raw details', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  render(
    <NaturalVoiceProvider index={38}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );

  const privateDetail = 'private upstream payload';
  act(() => mockHooks.onError(new Error(privateDetail)));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(mockTranslations.com_ui_voice_failed);
  expect(alert).not.toHaveTextContent('VOICE_UNCLASSIFIED_ERROR');
  expect(alert).not.toHaveTextContent(privateDetail);
  const failureCall = mockPersistVoiceEvent.mock.calls.find(
    ([entry]) => (entry as { event?: string }).event === 'failure.bridge',
  );
  expect(failureCall?.[0]).toMatchObject({
    event: 'failure.bridge',
    failure_phase: 'bridge',
    error_code: 'VOICE_UNCLASSIFIED_ERROR',
    failure_scope: 'session',
    session_state: 'ready',
    notice_decision: 'shown_close_session',
    request_id: expect.any(String),
    voice_session_id: 'session',
    timestamp: expect.any(String),
    elapsed_ms: expect.any(Number),
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toContain(privateDetail);
  expect(JSON.stringify(mockPersistVoiceEvent.mock.calls)).not.toContain(privateDetail);
  await waitFor(() => {
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: 'End voice conversation' }),
    ).not.toBeInTheDocument();
  });
  expect(failureCall).toBeDefined();
  const failureIndex = mockPersistVoiceEvent.mock.calls.findIndex(
    ([entry]) => (entry as { event?: string }).event === 'failure.bridge',
  );
  expect(mockPersistVoiceEvent.mock.invocationCallOrder[failureIndex]).toBeLessThan(
    mockFlushDiagnostics.mock.invocationCallOrder[0],
  );
  expect(screen.getByText('Microphone mode')).toBeVisible();
  errorLog.mockRestore();
});
it('journals a correlated cancellation that arrives while session close is in progress', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let finishClose!: () => void;
  mockClose.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishClose = resolve;
      }),
  );
  render(
    <NaturalVoiceProvider index={47}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toBeVisible(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'End voice conversation' }));
  await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));

  const turnRequestId = 'd7a83972-a2ad-493e-9d8e-392a0f2f4920';
  act(() => mockHooks.onError(new VoiceTurnError('VOICE_TURN_CANCELLED', turnRequestId, 'ref')));

  const failureCall = mockPersistVoiceEvent.mock.calls.find(
    ([entry]) => (entry as { event?: string }).event === 'failure.bridge',
  );
  expect(failureCall?.[0]).toMatchObject({
    event: 'failure.bridge',
    failure_phase: 'bridge',
    request_id: turnRequestId,
    error_code: 'VOICE_TURN_CANCELLED',
    failure_scope: 'turn',
    session_state: 'closing',
    notice_decision: 'ignored_cancel',
    voice_session_id: 'session',
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(errorLog.mock.calls)).not.toContain('transcript');

  await act(async () => finishClose());
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'End voice conversation' }),
    ).not.toBeInTheDocument(),
  );
  errorLog.mockRestore();
});
it.each(['TERMINAL_TURN_REJECTED', 'VOICE_NATIVE_CANCELLATION_FAILED'])(
  'announces identified %s outside the controls menu and keeps the call active',
  async (code) => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { container } = render(
      <NaturalVoiceProvider index={45}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() =>
      expect(screen.getByText('Listening', { selector: 'p[role="status"]' })).toBeVisible(),
    );

    act(() => mockHooks.onError(new VoiceTurnError(code, 'turn-1', 'ref-1')));

    const failureCall = mockPersistVoiceEvent.mock.calls.find(
      ([entry]) => (entry as { event?: string }).event === 'failure.bridge',
    );
    expect(failureCall?.[0]).toMatchObject({
      failure_phase: 'bridge',
      failure_scope: 'turn',
      session_state: 'ready',
      notice_decision: 'shown_keep_session',
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Voice failed');
    expect(alert.parentElement?.parentElement).toBe(document.body);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'title',
      'Listening',
    );
    expect(screen.getByTestId('voice-enabled')).toHaveTextContent('true');
    expect(mockClose).not.toHaveBeenCalled();
    errorLog.mockRestore();
  },
);
it('closes the session for a VoiceTurnError without a request identity', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  render(
    <NaturalVoiceProvider index={46}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );

  act(() => mockHooks.onError(new VoiceTurnError('TERMINAL_TURN_REJECTED', '')));

  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
});
it.each(['bridge-terminal', 'native-cancel-failed', 'native-refusal', 'cancelled'])(
  'keeps the existing session after four %s failures and delivers the next turn',
  async (kind) => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const index = 40;
    const conversationId = mockConversation.conversationId;
    render(
      <NaturalVoiceProvider index={index}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End voice conversation' })).toBeVisible(),
    );
    for (let i = 0; i < 4; i++) {
      if (kind === 'native-refusal') {
        mockAsk.mockReturnValueOnce(false);
        await act(async () => {
          await mockHooks.onTurn({
            contract_version: '1',
            type: 'turn.request',
            voice_session_id: 'session',
            request_id: `refused-${i}`,
            platform_context_ref: conversationId,
            text: 'refused question',
          });
        });
        expect(mockBridge.reject).toHaveBeenCalledWith(`refused-${i}`, 'PLATFORM_ERROR');
      } else if (kind === 'cancelled') {
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
            'aria-pressed',
            'true',
          ),
        );
        act(() =>
          mockHooks.onError(new VoiceTurnError('VOICE_TURN_CANCELLED', `old-${i}`, `ref-${i}`)),
        );
        expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      } else if (kind === 'native-cancel-failed') {
        act(() =>
          mockHooks.onError(
            new VoiceTurnError('VOICE_NATIVE_CANCELLATION_FAILED', `old-${i}`, `ref-${i}`),
          ),
        );
      } else {
        act(() =>
          mockHooks.onError(new VoiceTurnError('TERMINAL_TURN_REJECTED', `old-${i}`, `ref-${i}`)),
        );
      }
    }
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockDispose).not.toHaveBeenCalled();
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Waveform mode')).toBeVisible();
    await act(async () => {
      await mockHooks.onTurn({
        contract_version: '1',
        type: 'turn.request',
        voice_session_id: 'session',
        request_id: 'next',
        platform_context_ref: conversationId,
        text: 'next question',
      });
      acknowledgeNativeVoiceStart(index, conversationId, 'next', 125);
      acknowledgeNativeVoiceAnswer(index, conversationId, 'next', 125, [
        { responseMessageId: 'next-response', partIndex: 0 },
      ]);
      const response: TMessage = {
        messageId: 'next-response',
        conversationId,
        parentMessageId: 'next',
        sender: 'Assistant',
        isCreatedByUser: false,
        text: 'next answer',
        content: [{ type: ContentTypes.TEXT, text: 'next answer', phase: 'final_answer' }],
      };
      forwardNativeVoice(index, conversationId, 125, () => [response]);
      finishNativeVoice(index, conversationId, 125, response, true);
    });
    await waitFor(() => expect(mockBridge.complete).toHaveBeenCalledWith('next'));
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockMicrophone).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  },
);
it('waits for the old abort response before handing off one replacement without reconnecting', async () => {
  const index = 42;
  const conversationId = mockConversation.conversationId;
  mockAsk.mockImplementation(() => (mockIsSubmitting ? false : undefined));
  let release!: () => void;
  mockAbortStream.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ success: true });
      }),
  );
  const tree = () => (
    <NaturalVoiceProvider index={index}>
      <Controls />
    </NaturalVoiceProvider>
  );
  const view = render(tree());
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  const first = {
    contract_version: '1' as const,
    type: 'turn.request' as const,
    voice_session_id: 'session',
    request_id: 'old',
    platform_context_ref: conversationId,
    text: 'first question',
  };
  await act(async () => {
    await mockHooks.onTurn(first);
    acknowledgeNativeVoiceStart(index, conversationId, 'old', 123);
  });
  mockIsSubmitting = true;
  view.rerender(tree());
  let cancelling!: Promise<void>;
  let nextTurn!: Promise<void>;
  await act(async () => {
    cancelling = mockHooks.onCancel('old');
    nextTurn = mockHooks.onTurn({ ...first, request_id: 'next', text: 'next full question' });
    await Promise.resolve();
  });
  expect(mockAsk).toHaveBeenCalledTimes(1);
  expect(mockBridge.reject).not.toHaveBeenCalled();
  await act(async () => {
    release();
    await cancelling;
    await nextTurn;
  });
  mockIsSubmitting = false;
  view.rerender(tree());
  expect(mockAsk).toHaveBeenCalledTimes(2);
  expect(mockAsk.mock.calls[1][0].text).toBe('next full question');
  const response: TMessage = {
    messageId: 'next-response',
    conversationId,
    parentMessageId: 'next',
    sender: 'Assistant',
    text: 'next answer',
    isCreatedByUser: false,
    content: [{ type: ContentTypes.TEXT, text: 'next answer', phase: 'final_answer' }],
  };
  await act(async () => {
    acknowledgeNativeVoiceStart(index, conversationId, 'next', 124);
    acknowledgeNativeVoiceAnswer(index, conversationId, 'next', 124, [
      { responseMessageId: 'next-response', partIndex: 0 },
    ]);
    finishNativeVoice(index, conversationId, 124, response, true);
  });
  await waitFor(() => expect(mockBridge.complete).toHaveBeenCalledWith('next'));
  expect(mockAbortStream).toHaveBeenCalledTimes(1);
  expect(mockAbortStream).toHaveBeenCalledWith({ conversationId, generationCreatedAt: 123 });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockMicrophone).toHaveBeenCalledTimes(1);
  expect(mockClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
});

it.each(['unloaded', 'revalidating', 'off'])(
  'preserves a real native submission until history is ready (%s), without sending after Off',
  async (mode) => {
    mockRealChat = true;
    const conversationId = mockConversation.conversationId;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = [QueryKeys.messages, conversationId];
    if (mode === 'revalidating') {
      client.setQueryData(key, []);
      client
        .getQueryCache()
        .find(key)!
        .setState({
          isInvalidated: true,
          fetchStatus: 'fetching',
          dataUpdatedAt: Date.now() - 6000,
        });
    }
    const view = render(
      <RecoilRoot initializeState={({ set }) => set(store.queriesEnabled, false)}>
        <JotaiProvider store={createStore()}>
          <QueryClientProvider client={client}>
            <NaturalVoiceProvider index={42}>
              <Controls />
            </NaturalVoiceProvider>
          </QueryClientProvider>
        </JotaiProvider>
      </RecoilRoot>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    await act(async () =>
      mockHooks.onTurn({
        contract_version: '1',
        type: 'turn.request',
        voice_session_id: 'session',
        request_id: 'history-wait',
        platform_context_ref: conversationId,
        text: 'the full spoken question',
      }),
    );
    expect(mockNativeSubmissions).not.toHaveBeenCalled();
    expect(mockBridge.reject).not.toHaveBeenCalled();
    if (mode === 'off') {
      fireEvent.click(screen.getByText('Toggle'));
      await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
    }
    await act(async () => {
      client.setQueryData(key, []);
      client.getQueryCache().find(key)!.setState({ fetchStatus: 'idle' });
    });
    if (mode === 'off') {
      expect(mockNativeSubmissions).not.toHaveBeenCalled();
      expect(mockAbortStream).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(mockNativeSubmissions).toHaveBeenCalledTimes(1));
      expect(mockNativeSubmissions.mock.calls[0][0].clientRequestId).toBe('history-wait');
      await act(async () => acknowledgeNativeVoiceStart(42, conversationId, 'history-wait', 125));
      fireEvent.click(screen.getByText('Toggle'));
      await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
    }
    view.unmount();
    client.clear();
  },
);

it('uses real native ask, Recoil and history events to hand off a fast cancellation exactly once', async () => {
  mockRealChat = true;
  const index = 42;
  const conversationId = mockConversation.conversationId;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData([QueryKeys.messages, conversationId], []);
  let releaseAbort!: () => void;
  mockAbortStream.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseAbort = () => resolve({ success: true });
      }),
  );
  const view = render(
    <RecoilRoot initializeState={({ set }) => set(store.queriesEnabled, false)}>
      <JotaiProvider store={createStore()}>
        <QueryClientProvider client={client}>
          <NaturalVoiceProvider index={index}>
            <Controls />
          </NaturalVoiceProvider>
        </QueryClientProvider>
      </JotaiProvider>
    </RecoilRoot>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  const first = {
    contract_version: '1' as const,
    type: 'turn.request' as const,
    voice_session_id: 'session',
    request_id: 'real-old',
    platform_context_ref: conversationId,
    text: 'first complete question',
  };
  let cancellation!: Promise<void>;
  let nextTurn!: Promise<void>;
  await act(async () => {
    await mockHooks.onTurn(first);
    mockCaptionPorts.update({
      role: 'user',
      segmentId: 'busy-user',
      text: 'heard while the previous request is busy',
      final: false,
    });
    cancellation = mockHooks.onCancel(first.request_id);
    nextTurn = mockHooks.onTurn({
      ...first,
      request_id: 'real-next',
      text: 'Hello, can you hear me?',
    });
    await Promise.resolve();
  });
  expect(mockNativeSubmissions).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Heard: heard while the previous request is busy')).toBeNull();
  expect(mockBridge.reject).not.toHaveBeenCalled();
  await act(async () => acknowledgeNativeVoiceStart(index, conversationId, first.request_id, 123));
  expect(mockAbortStream).toHaveBeenCalledWith({ conversationId, generationCreatedAt: 123 });
  const preliminary = client.getQueryData<TMessage[]>([QueryKeys.messages, conversationId])!;
  await act(async () => mockNativeRelease(preliminary));
  expect(mockNativeSubmissions).toHaveBeenCalledTimes(1);
  const finalized = preliminary.map((message) =>
    message.isCreatedByUser
      ? message
      : {
          ...message,
          messageId: message.messageId.replace(/_+$/, ''),
          createdAt: new Date().toISOString(),
        },
  );
  await act(async () => client.setQueryData([QueryKeys.messages, conversationId], finalized));
  expect(mockNativeSubmissions).toHaveBeenCalledTimes(1);
  await act(async () => {
    releaseAbort();
    await cancellation;
    await nextTurn;
  });
  await waitFor(() => expect(mockNativeSubmissions).toHaveBeenCalledTimes(2));
  const next = mockNativeSubmissions.mock.calls[1][0];
  expect(next.clientRequestId).toBe('real-next');
  expect(next.userMessage.text).toBe('Hello, can you hear me?');
  expect(next.userMessage.parentMessageId).toBe(finalized.at(-1)!.messageId);
  expect(mockAsk).not.toHaveBeenCalled();
  const response: TMessage = {
    ...next.initialResponse,
    messageId: 'real-next-answer',
    text: 'Yes, I can help.',
    content: [{ type: ContentTypes.TEXT, phase: 'final_answer', text: 'Yes, I can help.' }],
  };
  await act(async () => {
    acknowledgeNativeVoiceStart(index, conversationId, 'real-next', 124);
    acknowledgeNativeVoiceAnswer(index, conversationId, 'real-next', 124, [
      { responseMessageId: response.messageId, partIndex: 0 },
    ]);
    forwardNativeVoice(index, conversationId, 124, () => [response]);
    finishNativeVoice(index, conversationId, 124, response, true);
  });
  await waitFor(() => expect(mockBridge.complete).toHaveBeenCalledWith('real-next'));
  await act(async () => finishNativeVoice(index, conversationId, 123, response, true));
  expect(mockNativeSubmissions).toHaveBeenCalledTimes(2);
  expect(mockBridge.reject).not.toHaveBeenCalled();
  expect(mockAbortStream).toHaveBeenCalledTimes(1);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockMicrophone).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  view.unmount();
  client.clear();
});

it('treats a mismatched answer epoch as a session binding fault through the real owner callback', async () => {
  const index = 43;
  const conversationId = mockConversation.conversationId;
  render(
    <NaturalVoiceProvider index={index}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  await act(async () => {
    await mockHooks.onTurn({
      contract_version: '1',
      type: 'turn.request',
      voice_session_id: 'session',
      request_id: 'epoch-mismatch',
      platform_context_ref: conversationId,
      text: 'a complete spoken question',
    });
    acknowledgeNativeVoiceStart(index, conversationId, 'epoch-mismatch', 123);
    acknowledgeNativeVoiceAnswer(index, conversationId, 'epoch-mismatch', 124, [
      { responseMessageId: 'wrong-epoch-answer', partIndex: 0 },
    ]);
  });
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  // Session cleanup disposes immediately and again after any late start settles.
  // The real media port is idempotent; this mock records both calls.
  expect(mockDispose).toHaveBeenCalledTimes(2);
  expect(mockBridge.delta).not.toHaveBeenCalled();
  expect(mockBridge.complete).not.toHaveBeenCalled();
  expect(screen.getByText('Microphone mode')).toBeVisible();
});

it('connects transcript submission, exact native ack, live answer and completion through the owner', async () => {
  const index = 35;
  const conversationId = mockConversation.conversationId;
  render(
    <NaturalVoiceProvider index={index}>
      <Controls />
    </NaturalVoiceProvider>,
  );
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End voice conversation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    ),
  );
  await mockHooks.onTurn({
    contract_version: '1',
    type: 'turn.request',
    voice_session_id: 'session',
    request_id: 'spoken-request',
    platform_context_ref: conversationId,
    text: 'spoken text',
  });
  expect(mockAsk).toHaveBeenCalledWith(
    { text: 'spoken text', conversationId },
    {
      overrideClientRequestId: 'spoken-request',
      overrideFiles: [],
      overrideManualSkills: [],
      overrideQuotes: [],
    },
  );
  acknowledgeNativeVoiceStart(index, conversationId, 'spoken-request', 123);
  acknowledgeNativeVoiceAnswer(index, conversationId, 'spoken-request', 123, [
    { responseMessageId: 'response', partIndex: 0 },
  ]);
  const response: TMessage = {
    messageId: 'response',
    conversationId,
    parentMessageId: 'spoken-request',
    sender: 'Assistant',
    isCreatedByUser: false,
    text: 'answer',
    content: [{ type: ContentTypes.TEXT, text: 'answer', phase: 'final_answer' }],
  };
  forwardNativeVoice(index, conversationId, 123, () => [response]);
  finishNativeVoice(index, conversationId, 123, response, true);
  await waitFor(() => expect(mockBridge.complete).toHaveBeenCalledWith('spoken-request'));
  expect(mockBridge.delta).toHaveBeenCalledWith('spoken-request', 'answer');
  fireEvent.click(screen.getByText('Toggle'));
  await waitFor(() => expect(screen.getByText('Microphone mode')).toBeVisible());
});

describe('local handoff provider', () => {
  afterEach(() => {
    delete process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL;
    jest.restoreAllMocks();
  });

  it('closes the handoff panel when toggled off before the child requests admission', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    const gate = { cancel: jest.fn(), dispose: jest.fn() };
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockReturnValue(gate);
    const view = render(<NaturalVoiceProvider index={44}><Controls /></NaturalVoiceProvider>);
    fireEvent.click(screen.getByText('Toggle'));
    expect(screen.getByTitle('Start voice conversation')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(screen.queryByTitle('Start voice conversation')).not.toBeInTheDocument());
    expect(gate.cancel).toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
    view.unmount();
  });

  it('passes a ready child turn to native ask and waits for the matching close receipt', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const requestId = '33333333-3333-4333-8333-333333333333';
    const conversationId = mockConversation.conversationId;
    const index = 44;
    let gateOptions: Parameters<typeof handoff.createVoiceHandoffStartGate>[0] | undefined;
    let parentOptions: Parameters<typeof handoff.createVoiceHandoffParent>[0] | undefined;
    let observedRequests: ReturnType<typeof voiceRequests.createVoiceRequests> | undefined;
    const createRequests = voiceRequests.createVoiceRequests;
    jest.spyOn(voiceRequests, 'createVoiceRequests').mockImplementation((options) => {
      observedRequests = createRequests(options);
      jest.spyOn(observedRequests, 'onTurn');
      return observedRequests;
    });
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockImplementation((options) => {
      gateOptions = options;
      return { cancel: jest.fn(), dispose: jest.fn() };
    });
    const stop = jest.fn();
    jest.spyOn(handoff, 'createVoiceHandoffParent').mockImplementation((options) => {
      parentOptions = options;
      return { bridge: mockBridge, grantRequest: () => true, stop, dispose: jest.fn() };
    });
    mockCreate.mockImplementation(async (context, _signal, admissionRequestId) => ({
      sessionId,
      requestId: admissionRequestId,
      contextRef: context.conversationId,
      expiresAt: Date.now() + 60000,
    }));
    mockJoin.mockResolvedValue({
      sessionId,
      contextRef: conversationId,
      serverUrl: 'wss://test.invalid',
      token: 'fixture',
    });
    const view = render(<NaturalVoiceProvider index={index}><Controls /></NaturalVoiceProvider>);
    fireEvent.click(screen.getByText('Toggle'));
    await act(async () => {
      await gateOptions!.onRequest(requestId, new AbortController().signal);
      parentOptions!.onReady();
    });
    const turn = {
      contract_version: '1' as const,
      type: 'turn.request' as const,
      voice_session_id: sessionId,
      request_id: requestId,
      platform_context_ref: conversationId,
      text: 'a complete spoken question',
      input_context: {
        source: 'livekit-chat-context-v1' as const,
        selected_item_id: 'speech-item',
        items: [{ item_id: 'speech-item', text: 'a complete spoken question' }],
      },
    };
    let turnFinished = false;
    let pendingTurn!: Promise<void>;
    await act(async () => {
      pendingTurn = parentOptions!.onTurn(turn).then(() => { turnFinished = true; });
      await Promise.resolve();
    });
    expect(turnFinished).toBe(false);
    expect(mockBridge.reject).not.toHaveBeenCalled();
    expect(mockAsk).not.toHaveBeenCalled();
    await act(async () => {
      parentOptions!.onMediaStatus({
        connected: true,
        microphonePublished: true,
        microphoneEnabled: true,
        agentAudioSubscribed: false,
        audioPlaybackAllowed: false,
      });
      await pendingTurn;
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'End voice conversation', pressed: true }))
      .toHaveAttribute('aria-pressed', 'true'));
    expect(observedRequests!.onTurn).toHaveBeenCalledWith(turn);
    expect(mockAsk).toHaveBeenCalledWith(
      { text: turn.text, conversationId },
      { overrideClientRequestId: requestId, overrideFiles: [], overrideManualSkills: [], overrideQuotes: [] },
    );
    acknowledgeNativeVoiceStart(index, conversationId, requestId, 123);
    acknowledgeNativeVoiceAnswer(index, conversationId, requestId, 123, [
      { responseMessageId: 'response', partIndex: 0 },
    ]);
    const response: TMessage = {
      messageId: 'response', conversationId, parentMessageId: requestId, sender: 'Assistant',
      isCreatedByUser: false, text: 'answer',
      content: [{ type: ContentTypes.TEXT, text: 'answer', phase: 'final_answer' }],
    };
    forwardNativeVoice(index, conversationId, 123, () => [response]);
    finishNativeVoice(index, conversationId, 123, response, true);
    await waitFor(() => expect(mockBridge.complete).toHaveBeenCalledWith(requestId));
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    const closeRequestId = stop.mock.calls[0][0] as string;
    await act(async () => {
      parentOptions!.onMediaClosed({
        closeRequestId: '44444444-4444-4444-8444-444444444444',
        mediaClosed: true,
        bridgeDisposed: true,
      });
    });
    await waitFor(() => expect(mockClose).toHaveBeenCalledWith(sessionId));
    expect(screen.getByTitle('Start voice conversation')).toBeInTheDocument();
    await act(async () => {
      parentOptions!.onMediaClosed({ closeRequestId, mediaClosed: true, bridgeDisposed: true });
    });
    expect(mockClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTitle('Start voice conversation')).not.toBeInTheDocument());
    expect(createVoiceRoom).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each(['session', 'turn'] as const)(
    'does not submit a first turn after %s cancellation before microphone readiness',
    async (cancelKind) => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const requestId = '33333333-3333-4333-8333-333333333333';
    let gateOptions: Parameters<typeof handoff.createVoiceHandoffStartGate>[0] | undefined;
    let parentOptions: Parameters<typeof handoff.createVoiceHandoffParent>[0] | undefined;
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockImplementation((options) => {
      gateOptions = options;
      return { cancel: jest.fn(), dispose: jest.fn() };
    });
    jest.spyOn(handoff, 'createVoiceHandoffParent').mockImplementation((options) => {
      parentOptions = options;
      return {
        bridge: mockBridge,
        grantRequest: () => true,
        stop: (closeRequestId) => options.onMediaClosed({ closeRequestId, mediaClosed: true, bridgeDisposed: true }),
        dispose: jest.fn(),
      };
    });
    mockCreate.mockImplementation(async (context, _signal, id) => ({
      sessionId, requestId: id, contextRef: context.conversationId, expiresAt: Date.now() + 60000,
    }));
    mockJoin.mockResolvedValue({
      sessionId, contextRef: mockConversation.conversationId,
      serverUrl: 'wss://test.invalid', token: 'fixture',
    });
    const view = render(<NaturalVoiceProvider index={44}><Controls /></NaturalVoiceProvider>);
    fireEvent.click(screen.getByText('Toggle'));
    const abort = new AbortController();
    await act(async () => {
      await gateOptions!.onRequest(requestId, abort.signal);
      parentOptions!.onReady();
    });
    let pendingTurn!: Promise<void>;
    await act(async () => {
      pendingTurn = parentOptions!.onTurn({
        contract_version: '1', type: 'turn.request', voice_session_id: sessionId,
        request_id: requestId, platform_context_ref: mockConversation.conversationId,
        text: 'cancel before microphone',
      });
      await Promise.resolve();
      if (cancelKind === 'session') abort.abort();
      else await parentOptions!.onCancel(requestId);
      parentOptions!.onMediaStatus({
        connected: true, microphonePublished: true, microphoneEnabled: true,
        agentAudioSubscribed: false, audioPlaybackAllowed: false,
      });
      await pendingTurn;
    });
    expect(mockAsk).not.toHaveBeenCalled();
    expect(mockBridge.reject).not.toHaveBeenCalled();
    if (cancelKind === 'turn') fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockClose).toHaveBeenCalledWith(sessionId));
    view.unmount();
  });

  it('still closes the server admission when the child reports a failed media close', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    let gateOptions: Parameters<typeof handoff.createVoiceHandoffStartGate>[0] | undefined;
    let parentOptions: Parameters<typeof handoff.createVoiceHandoffParent>[0] | undefined;
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockImplementation((options) => {
      gateOptions = options;
      return { cancel: jest.fn(), dispose: jest.fn() };
    });
    const stop = jest.fn((closeRequestId: string) => {
      parentOptions!.onMediaClosed({ closeRequestId, mediaClosed: false, bridgeDisposed: true });
    });
    jest.spyOn(handoff, 'createVoiceHandoffParent').mockImplementation((options) => {
      parentOptions = options;
      return { bridge: mockBridge, grantRequest: () => true, stop, dispose: jest.fn() };
    });
    mockCreate.mockImplementation(async (context, _signal, requestId) => ({
      sessionId, requestId, contextRef: context.conversationId, expiresAt: Date.now() + 60000,
    }));
    mockJoin.mockResolvedValue({
      sessionId, contextRef: mockConversation.conversationId,
      serverUrl: 'wss://test.invalid', token: 'fixture',
    });
    const view = render(<NaturalVoiceProvider index={44}><Controls /></NaturalVoiceProvider>);
    fireEvent.click(screen.getByText('Toggle'));
    await act(async () => {
      await gateOptions!.onRequest('33333333-3333-4333-8333-333333333333', new AbortController().signal);
      parentOptions!.onReady();
      parentOptions!.onMediaStatus({
        connected: true, microphonePublished: true, microphoneEnabled: true,
        agentAudioSubscribed: false, audioPlaybackAllowed: false,
      });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'End voice conversation', pressed: true }))
      .toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockClose).toHaveBeenCalledWith(sessionId));
    await waitFor(() => expect(screen.getByText(mockTranslations.com_ui_voice_cleanup_failed)).toBeInTheDocument());
    expect(stop).toHaveBeenCalledTimes(2);
    expect(stop.mock.calls[1][0]).toBe(stop.mock.calls[0][0]);
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle('Start voice conversation')).toBeInTheDocument();
    view.unmount();
  });

  it('keeps native voice when the gate is missing or the URL differs', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/other/';
    const view = render(<NaturalVoiceProvider index={44}><Controls /></NaturalVoiceProvider>);
    fireEvent.click(screen.getByText('Toggle'));
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(createVoiceRoom).toHaveBeenCalled();
    expect(screen.queryByTitle('Start voice conversation')).not.toBeInTheDocument();
    view.unmount();
  });

  it('waits for child request and releases the gate at grant before media readiness', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    let gateOptions: Parameters<typeof handoff.createVoiceHandoffStartGate>[0] | undefined;
    let parentOptions: Parameters<typeof handoff.createVoiceHandoffParent>[0] | undefined;
    const gate = { cancel: jest.fn(), dispose: jest.fn() };
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockImplementation((options) => {
      gateOptions = options;
      return gate;
    });
    const grantRequest = jest.fn(() => true);
    jest.spyOn(handoff, 'createVoiceHandoffParent').mockImplementation((options) => {
      parentOptions = options;
      return {
        bridge: mockBridge,
        grantRequest,
        stop: jest.fn((closeRequestId) =>
          options.onMediaClosed({ closeRequestId, mediaClosed: true, bridgeDisposed: true }),
        ),
        dispose: jest.fn(),
      };
    });
    const sessionId = '22222222-2222-4222-8222-222222222222';
    mockCreate.mockImplementation(async (context, _signal, requestId) => ({
      sessionId,
      requestId,
      contextRef: context.conversationId,
      expiresAt: Date.now() + 60000,
    }));
    mockJoin.mockImplementation(async () => ({
      sessionId,
      contextRef: mockConversation.conversationId,
      serverUrl: 'wss://test.invalid',
      token: 'fixture',
    }));
    const view = render(
      <NaturalVoiceProvider index={44}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    expect(screen.getByTitle('Start voice conversation')).toHaveAttribute(
      'src',
      'http://localhost:33090/voice-engine/',
    );
    expect(mockCreate).not.toHaveBeenCalled();
    expect(createVoiceRoom).not.toHaveBeenCalled();
    const requestId = '33333333-3333-4333-8333-333333333333';
    const abort = new AbortController();
    let gateFinished = false;
    await act(async () => {
      void gateOptions!.onRequest(requestId, abort.signal).then(() => {
        gateFinished = true;
      });
    });
    await waitFor(() => expect(grantRequest).toHaveBeenCalledWith(requestId));
    expect(gateFinished).toBe(true);
    expect(parentOptions?.grant.voiceSessionId).toBe(sessionId);
    expect(createVoiceRoom).not.toHaveBeenCalled();
    expect(screen.getByTestId('voice-enabled')).toHaveTextContent('true');
    expect(mockAsk).not.toHaveBeenCalled();
    // Ready and microphone have not been reported, so the gate is already complete while session startup remains pending.
    abort.abort();
    await act(async () => {
      parentOptions?.onMediaClosed({
        closeRequestId: '',
        mediaClosed: false,
        bridgeDisposed: false,
      });
    });
    view.unmount();
  });

  it('closes an admission and never grants a late join after cancellation', async () => {
    process.env.VITE_LEAF_VOICE_HANDOFF_VERIFIED_URL = 'http://localhost:33090/voice-engine/';
    let gateOptions: Parameters<typeof handoff.createVoiceHandoffStartGate>[0] | undefined;
    jest.spyOn(handoff, 'createVoiceHandoffStartGate').mockImplementation((options) => {
      gateOptions = options;
      return { cancel: jest.fn(), dispose: jest.fn() };
    });
    const parent = jest.spyOn(handoff, 'createVoiceHandoffParent');
    let resolveJoin!: (value: object) => void;
    mockJoin.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveJoin = resolve;
        }),
    );
    const view = render(
      <NaturalVoiceProvider index={44}>
        <Controls />
      </NaturalVoiceProvider>,
    );
    fireEvent.click(screen.getByText('Toggle'));
    const abort = new AbortController();
    let rejected = false;
    await act(async () => {
      void gateOptions!
        .onRequest('33333333-3333-4333-8333-333333333333', abort.signal)
        .catch(() => {
          rejected = true;
        });
    });
    await waitFor(() => expect(mockJoin).toHaveBeenCalled());
    await act(async () => {
      abort.abort();
      resolveJoin({
        sessionId: 'session',
        contextRef: mockConversation.conversationId,
        serverUrl: 'wss://test.invalid',
        token: 'fixture',
      });
    });
    await waitFor(() => expect(mockClose).toHaveBeenCalledWith('session'));
    expect(rejected).toBe(true);
    expect(parent).not.toHaveBeenCalled();
    expect(createVoiceRoom).not.toHaveBeenCalled();
    view.unmount();
  });
});
