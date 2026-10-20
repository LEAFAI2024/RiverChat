import React, { useMemo, useState } from 'react';
import { webcrypto } from 'node:crypto';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { AxiosError, AxiosHeaders } from 'axios';
import { serialize, deserialize } from 'node:v8';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { TextEncoder, TextDecoder } from 'node:util';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import { QueryKeys, EModelEndpoint, dataService } from 'librechat-data-provider';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { filesFamily, isSubmittingFamily, resetSubmitting } from '@librechat/chat/react';
import { Provider as JotaiProvider, createStore, getDefaultStore, useAtom } from 'jotai';
import {
  activeGenerationCreatedAtByConvoId,
  activeGenerationProtocolVersionByConvoId,
  showStopButtonByIndex,
} from '@librechat/chat/react';
import type { LeafRoom, TConversation } from 'librechat-data-provider';
import type { CachedLeafContext } from '~/data-provider/Leaf/cache';
import type { Transport } from '~/hooks/Chat/contract';
import type { ChatFormValues } from '~/common';
import {
  nativeComposer,
  composerTransport,
  configureNativeComposer,
  captureNativeComposerLease,
} from '~/data-provider/Leaf/native-composer';
import { getNewConversationDraftId, getPendingDraftId, getDraft, setDraft } from '~/utils/drafts';
import { ChatTransportContext, defaultChatTransport } from '~/Providers/ChatTransportContext';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { LeafComposerProvider } from '~/data-provider/Leaf/composer-provider';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { AuthContextProvider } from '~/hooks/AuthContext';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { leafCache } from '~/data-provider/Leaf/cache';
import { startupConfigKey } from '~/data-provider';
import useLocalize from '~/hooks/useLocalize';
import ChatForm from '../ChatForm';
import store from '~/store';
import '~/Providers/SteerHostContext';

const initialConversation = {
  conversationId: 'new',
  endpoint: EModelEndpoint.openAI,
  model: 'gpt-4o',
  title: 'New Chat',
} as TConversation;

const ask = jest.fn();
const newConversation = jest.fn();
const stopGeneration = jest.fn();
const transport: Transport = {
  ...defaultChatTransport,
  listQueued: async () => [],
  steer: jest.fn(async (params) => ({
    status: 'queued' as const,
    steerId: 'test-steer',
    position: 0,
    conversationId: params.conversationId,
  })),
};

function NewChatAction() {
  const { handleNewChatClick } = useNewChat();
  const localize = useLocalize();
  return (
    <a href="/c/new" onClick={handleNewChatClick}>
      {localize('com_ui_new_chat')}
    </a>
  );
}

function NavigableComposer() {
  const conversation = useRecoilValue(store.conversationByIndex(0));
  return (
    <>
      <NewChatAction />
      <Harness conversation={conversation ?? initialConversation} />
    </>
  );
}

function Harness({
  conversation,
  routePending = false,
  onAsk = ask,
  speechSettingsInitialized = false,
}: {
  conversation: TConversation;
  routePending?: boolean;
  onAsk?: typeof ask;
  speechSettingsInitialized?: boolean;
}) {
  const [files, setFiles] = useAtom(filesFamily(0));
  const [isSubmitting] = useAtom(isSubmittingFamily(0));
  const [, setFilesLoading] = useState(false);
  const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  const chatHelpers = useMemo<React.ContextType<typeof ChatContext>>(
    () => ({
      index: 0,
      conversation,
      setConversation: () => undefined,
      files,
      setFiles,
      isSubmitting,
      setIsSubmitting: () => undefined,
      submissionReady: true,
      canSubmit: () => true,
      filesLoading: false,
      setFilesLoading,
      newConversation,
      handleStopGenerating: stopGeneration,
      stopGenerating: () => Promise.resolve(),
      getMessages: () => [],
      messagesKey: 'new',
      latestMessageId: undefined,
      latestMessageDepth: undefined,
      useLiveAttachments: () => ({}),
      feedbackEnabled: false,
      setMessages: () => undefined,
      ask: onAsk,
      regenerate: () => undefined,
      setSiblingIdx: () => undefined,
      abortScroll: false,
      setAbortScroll: () => undefined,
      preset: null,
      setPreset: () => undefined,
      optionSettings: {},
      setOptionSettings: () => undefined,
      handleRegenerate: () => undefined,
      handleContinue: () => undefined,
    }),
    [conversation, files, setFiles, isSubmitting, onAsk],
  );
  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <ChatForm
          index={0}
          routePending={routePending}
          isLandingPage
          enterToSend
          autoSendText={-1}
          speechSettingsInitialized={speechSettingsInitialized}
          footerBelow={false}
          centerFormOnLanding={false}
        />
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function mountComposer(
  conversation = initialConversation,
  {
    pathname = `/c/${conversation.conversationId}`,
    query = 'agent_id=agent_test&q=hi&submit=true',
    routePending = false,
    speechSettingsInitialized = false,
    liveRun = false,
    userProvideKey = false,
    userKeyMissing = false,
    leafContext,
    withNewChatAction = false,
  }: {
    pathname?: string;
    query?: string;
    routePending?: boolean;
    speechSettingsInitialized?: boolean;
    liveRun?: boolean;
    userProvideKey?: boolean;
    userKeyMissing?: boolean;
    leafContext?: CachedLeafContext;
    withNewChatAction?: boolean;
  } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, cacheTime: Infinity },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.models], { [EModelEndpoint.openAI]: ['gpt-4o'] });
  queryClient.setQueryData(startupConfigKey(true), { modelSpecs: { list: [] } });
  queryClient.setQueryData(startupConfigKey(false), { modelSpecs: { list: [] } });
  queryClient.setQueryData([QueryKeys.fileConfig], {});
  queryClient.setQueryData([QueryKeys.tokenConfig], {});
  queryClient.setQueryData([QueryKeys.customConfigSpeech], {});
  if (!userKeyMissing) {
    queryClient.setQueryData([QueryKeys.name, EModelEndpoint.openAI], { expiresAt: '' });
  }
  queryClient.setQueryData([QueryKeys.name, EModelEndpoint.agents], { expiresAt: '' });
  queryClient.setQueryData([QueryKeys.name, EModelEndpoint.assistants], { expiresAt: '' });
  queryClient.setQueryData([QueryKeys.messages, conversation.conversationId], []);
  queryClient.setQueryData([QueryKeys.messages, 'other-chat'], []);
  queryClient.setQueryData([QueryKeys.messages, 'chat-b'], []);
  queryClient.setQueryData([QueryKeys.assistant, EModelEndpoint.assistants, 'asst_test'], {
    id: 'asst_test',
    model: 'gpt-4o',
  });
  queryClient.setQueryData([QueryKeys.toolAuth, 'web_search'], { authenticated: false });
  queryClient.setQueryData([QueryKeys.toolFavorites], []);
  queryClient.setQueryData([QueryKeys.skillStates], {});
  queryClient.setQueryData([QueryKeys.agent, 'agent_test'], {
    id: 'agent_test',
    name: 'Test agent',
    provider: EModelEndpoint.openAI,
    model: 'gpt-4o',
    tools: [],
  });
  queryClient.setQueryData([QueryKeys.endpoints], {
    [EModelEndpoint.openAI]: { order: 0, userProvide: userProvideKey },
    [EModelEndpoint.agents]: { order: 1 },
  });
  let navigate: ReturnType<typeof useNavigate>;
  let location: ReturnType<typeof useLocation>;
  function NavigationBridge() {
    navigate = useNavigate();
    location = useLocation();
    return null;
  }
  const jotaiStore = createStore();
  if (liveRun) {
    jotaiStore.set(showStopButtonByIndex(0), true);
    jotaiStore.set(activeGenerationCreatedAtByConvoId(conversation.conversationId ?? ''), 1000);
    jotaiStore.set(activeGenerationProtocolVersionByConvoId(conversation.conversationId ?? ''), 2);
  }
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <JotaiProvider store={jotaiStore}>
        <RecoilRoot
          initializeState={({ set }) => {
            if (withNewChatAction) {
              set(store.conversationByIndex(0), conversation);
            }
            if (liveRun) {
              jotaiStore.set(isSubmittingFamily(0), true);
            }
            if (speechSettingsInitialized) {
              set(store.engineSTT, 'external');
              set(store.autoTranscribeAudio, false);
            }
          }}
        >
          <MemoryRouter initialEntries={[`${pathname}?${query}`]}>
            <NavigationBridge />
            <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
              <ChatTransportContext.Provider value={transport}>
                <DndProvider backend={HTML5Backend}>
                  {leafContext ? (
                    <ChatSettingsContext.Provider
                      value={{ ...defaultChatSettings, saveDrafts: false }}
                    >
                      <LeafComposerProvider context={leafContext}>{children}</LeafComposerProvider>
                    </ChatSettingsContext.Provider>
                  ) : (
                    children
                  )}
                </DndProvider>
              </ChatTransportContext.Provider>
            </AuthContextProvider>
          </MemoryRouter>
        </RecoilRoot>
      </JotaiProvider>
    </QueryClientProvider>
  );
  const view = render(
    withNewChatAction ? (
      <NavigableComposer />
    ) : (
      <Harness
        conversation={conversation}
        routePending={routePending}
        speechSettingsInitialized={speechSettingsInitialized}
      />
    ),
    {
      wrapper,
    },
  );
  return {
    ...view,
    queryClient,
    jotaiStore,
    navigate: (to: string) => navigate(to),
    getLocation: () => location,
  };
}

afterEach(() => {
  resetSubmitting(getDefaultStore());
});

describe('ChatForm native draft provenance', () => {
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder, configurable: true });
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(globalThis, 'structuredClone', {
      value: (value: unknown) => deserialize(serialize(value)),
      configurable: true,
    });
    localStorage.clear();
    beginLeafSession('chat-form-scope');
    ask.mockReset();
    await leafCache.unlock('chat-form-scope', Buffer.alloc(32, 17).toString('base64'));
  });

  afterEach(() => {
    act(() => lockActiveLeafSession());
    configureNativeComposer('native');
    jest.restoreAllMocks();
  });

  it.each([
    ['cloud', false, 'new'],
    ['local', false, 'new'],
    ['cloud', true, 'new'],
    ['local', true, 'new'],
    ['cloud', true, 'pending'],
    ['local', true, 'pending'],
  ] as const)(
    'exposes real new-chat conflict recovery until the user chooses %s (navigate=%s, slot=%s)',
    async (choice, withNewChatAction, slotKind) => {
      const conflictedDraftId =
        slotKind === 'new' ? getNewConversationDraftId(0) : getPendingDraftId(0);
      const room: LeafRoom = {
        type: 'single',
        groupIds: ['1'],
        state: 'READY',
        updatedAt: new Date().toISOString(),
      };
      const context: CachedLeafContext = {
        accountId: 'chat-form-scope',
        room,
        cacheMaxAgeMs: 72 * 3600000,
        servedAt: new Date().toISOString(),
        sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
        groups: [
          {
            groupId: '1',
            name: 'Synthetic group',
            roles: [],
            state: 'FRESH',
            lastError: null,
            snapshot: {
              version: 'test',
              payload: '{}',
              payloadHash: 'test',
              capturedAt: new Date().toISOString(),
            },
          },
        ],
      };
      const record = {
        room: { type: 'single' as const, groupIds: ['1'] },
        slot: { kind: slotKind, index: 0 },
        revision: 1,
        state: {
          text: 'Synthetic local draft',
          files: { fileIds: [], pendingPastes: {} },
        },
      };
      const envelope = {
        version: 1,
        records: [record],
        operations: [
          {
            kind: 'save',
            input: {
              room: record.room,
              slot: record.slot,
              state: record.state,
              expectedRevision: 0,
              operationId: crypto.randomUUID(),
            },
          },
        ],
      };
      await leafCache.write(context.accountId, 'composer-v1', envelope);
      const list = jest.spyOn(composerTransport, 'list').mockResolvedValue([
        {
          ...record,
          revision: 2,
          state: { ...record.state, text: 'Synthetic cloud draft' },
        },
      ]);
      const conflict = new AxiosError('Synthetic conflict', undefined, undefined, undefined, {
        status: 409,
        statusText: 'Conflict',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { error_code: 'COMPOSER_REVISION_CONFLICT' },
      });
      const save = jest
        .spyOn(composerTransport, 'save')
        .mockRejectedValueOnce(conflict)
        .mockImplementation(async (input) => ({
          operationId: input.operationId,
          records: [
            {
              room: input.room,
              slot: input.slot,
              state: input.state,
              revision: input.expectedRevision + 1,
            },
          ],
        }));
      const recovery = jest.spyOn(nativeComposer, 'recoverConflict');
      const readConflict = async () => {
        const cached = await leafCache.read<typeof envelope & { revisionConflicts: string[] }>(
          context.accountId,
          'composer-v1',
        );
        if (!cached) throw new Error('EXPECTED_RETAINED_CONFLICT');
        // Leaving the saved conversation may autosave its own draft. It must
        // not change the conflicted new-chat target or its queued operation.
        return {
          ...cached,
          records: cached.records.filter((entry) => entry.slot.kind === slotKind),
          operations: cached.operations.filter((entry) => entry.input.slot.kind === slotKind),
        };
      };
      const conflictedSaves = () =>
        save.mock.calls.filter(([input]) => input.slot.kind === slotKind);
      const savedConversation = {
        ...initialConversation,
        conversationId: 'f2938f9d-9927-4f8d-bfd7-b97cc68b4b4d',
      };
      jest.spyOn(dataService, 'getLeafConversationRoom').mockResolvedValue(room);
      const view = mountComposer(withNewChatAction ? savedConversation : initialConversation, {
        query: '',
        leafContext: context,
        withNewChatAction,
      });
      try {
        await waitFor(() => expect(nativeComposer.getStatus()).toBe('conflict'));
        if (withNewChatAction) {
          await waitFor(() => expect(screen.getByTestId('text-input')).toBeEnabled());
          const beforeNavigation = await readConflict();
          fireEvent.click(screen.getByRole('link', { name: 'New chat' }));
          await waitFor(() => expect(view.getLocation().pathname).toBe('/c/new'));
          expect(await readConflict()).toEqual(beforeNavigation);
        }
        if (slotKind === 'new') expect(screen.getByTestId('text-input')).toBeDisabled();
        expect(() => captureNativeComposerLease(conflictedDraftId)).toThrow(
          'LEAF_COMPOSER_REVISION_CONFLICT',
        );
        expect(ask).not.toHaveBeenCalled();
        expect(recovery).not.toHaveBeenCalled();
        expect(conflictedSaves()).toHaveLength(1);
        expect(await readConflict()).toEqual({
          ...envelope,
          revisionConflicts: [envelope.operations[0].input.operationId],
        });
        const button = await screen.findByRole('button', {
          name: choice === 'cloud' ? 'Restore' : 'Save drafts locally',
        });
        expect(button).toBeEnabled();
        expect(screen.getByTestId('text-input')).not.toHaveAttribute(
          'placeholder',
          'Set your Key in the Header menu to chat.',
        );
        if (choice === 'local') {
          list.mockRejectedValueOnce(new Error('SYNTHETIC_RECOVERY_OFFLINE'));
          fireEvent.click(button);
          await waitFor(() =>
            expect(screen.getByRole('alert')).toHaveTextContent(
              'Your drafts could not be restored. They have been retained. Please retry.',
            ),
          );
          if (slotKind === 'new') expect(screen.getByTestId('text-input')).toBeDisabled();
          expect(() => captureNativeComposerLease(conflictedDraftId)).toThrow(
            'LEAF_COMPOSER_REVISION_CONFLICT',
          );
          expect(ask).not.toHaveBeenCalled();
          expect(conflictedSaves()).toHaveLength(1);
          const retained = await readConflict();
          expect(retained?.operations).toEqual(envelope.operations);
          expect(retained?.records).toEqual(envelope.records);
          expect(button).toBeEnabled();
        }
        fireEvent.click(button);
        await waitFor(() => expect(screen.getByTestId('text-input')).toBeEnabled());
        await waitFor(() =>
          expect(() => captureNativeComposerLease(conflictedDraftId)).not.toThrow(),
        );
        expect(recovery).toHaveBeenCalledWith(envelope.operations[0].input.operationId, choice);
        const chosenText = choice === 'cloud' ? 'Synthetic cloud draft' : 'Synthetic local draft';
        if (slotKind === 'new') expect(screen.getByTestId('text-input')).toHaveValue(chosenText);
        const lease = captureNativeComposerLease(conflictedDraftId);
        if (!lease) throw new Error('EXPECTED_RECOVERED_LEASE');
        expect(nativeComposer.read(lease).text).toBe(chosenText);
        expect(ask).not.toHaveBeenCalled();
        // Only an explicit choice may be followed by autosaving attachment metadata.
        for (const [input] of conflictedSaves().slice(1)) {
          expect(input.state.text).toBe(
            choice === 'cloud' ? 'Synthetic cloud draft' : 'Synthetic local draft',
          );
          expect(input.expectedRevision).toBeGreaterThanOrEqual(2);
        }
      } finally {
        view.unmount();
        view.queryClient.clear();
      }
    },
  );

  it.each([true, false])(
    'waits for the saved conversation binding before reading persisted provenance (admitted=%s)',
    async (admitted) => {
      const id = crypto.randomUUID();
      const room: LeafRoom = {
        type: 'single',
        groupIds: ['1'],
        state: 'READY',
        updatedAt: new Date().toISOString(),
      };
      const context: CachedLeafContext = {
        accountId: 'chat-form-scope',
        room,
        cacheMaxAgeMs: 72 * 3600000,
        servedAt: new Date().toISOString(),
        sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
        groups: [
          {
            groupId: '1',
            name: 'Test group',
            roles: [],
            state: 'FRESH',
            lastError: null,
            snapshot: {
              version: 'test',
              payload: '{}',
              payloadHash: 'test',
              capturedAt: new Date().toISOString(),
            },
          },
        ],
      };
      jest.spyOn(composerTransport, 'list').mockResolvedValue([
        {
          room: { type: 'single', groupIds: ['1'] },
          slot: { kind: 'conversation', id },
          revision: 1,
          state: {
            text: '',
            files: { fileIds: ['saved-file'], pendingPastes: {} },
          },
        },
      ]);
      jest.spyOn(composerTransport, 'save').mockImplementation(async (input) => ({
        operationId: input.operationId,
        records: [
          {
            room: input.room,
            slot: input.slot,
            state: input.state,
            revision: input.expectedRevision + 1,
          },
        ],
      }));
      jest.spyOn(composerTransport, 'move').mockImplementation(async (input) => ({
        operationId: input.operationId,
        records: [
          {
            room: input.from.room,
            slot: input.from.slot,
            revision: input.from.expectedRevision + 1,
            state: { text: '', files: { fileIds: [], pendingPastes: {} } },
          },
          {
            room: input.to.room,
            slot: input.to.slot,
            revision: input.to.expectedRevision + 1,
            state: nativeComposer.read(
              nativeComposer.capture({ room: input.from.room, slot: input.from.slot }),
            ),
          },
        ],
      }));
      let resolveBinding!: (value: LeafRoom | null) => void;
      const binding = jest.spyOn(dataService, 'getLeafConversationRoom').mockReturnValue(
        new Promise<LeafRoom | null>((resolve) => {
          resolveBinding = resolve;
        }),
      );
      const read = jest.spyOn(nativeComposer, 'read');
      const initialize = jest.spyOn(nativeComposer, 'initialize');
      const savedReads = () =>
        read.mock.calls.filter(
          ([lease]) => lease.target.slot.kind === 'conversation' && lease.target.slot.id === id,
        );
      const view = mountComposer(initialConversation, {
        query: '',
        leafContext: context,
        liveRun: true,
      });
      try {
        await act(async () => {
          await initialize.mock.results[0].value;
        });
        await waitFor(() => expect(captureNativeComposerLease(getPendingDraftId(0))).toBeDefined());
        await act(async () => {
          view.jotaiStore.set(isSubmittingFamily(0), false);
          view.rerender(<Harness conversation={{ ...initialConversation, conversationId: id }} />);
        });
        await waitFor(() => expect(binding).toHaveBeenCalledTimes(1));
        expect(() => captureNativeComposerLease(id)).toThrow('LEAF_COMPOSER_SCOPE_MISSING');
        expect(savedReads()).toHaveLength(0);
        const textarea = screen.getByTestId('text-input');
        expect(textarea).toBeDisabled();
        expect(textarea).toHaveAttribute(
          'data-leaf-composer-disabled-reasons',
          'provenance-pending',
        );
        fireEvent.submit(textarea.closest('form')!);
        expect(ask).not.toHaveBeenCalled();

        await act(async () => resolveBinding(admitted ? room : null));
        if (admitted) {
          await waitFor(() => expect(savedReads().length).toBeGreaterThan(0));
          const provenance = read.mock.results.some(
            (result, index) =>
              read.mock.calls[index][0].target.slot.kind === 'conversation' &&
              result.type === 'return' &&
              result.value.files.fileIds.includes('saved-file'),
          );
          expect(provenance).toBe(true);
          await waitFor(() => expect(screen.getByTestId('text-input')).toBeEnabled());
          expect(screen.getByTestId('text-input')).toHaveAttribute(
            'data-leaf-composer-disabled-reasons',
            'ready',
          );
        } else {
          await waitFor(() =>
            expect(
              view.queryClient.getQueryData([
                QueryKeys.leafConversationRoom,
                context.accountId,
                id,
              ]),
            ).toBeNull(),
          );
          expect(savedReads()).toHaveLength(0);
          expect(() => captureNativeComposerLease(id)).toThrow('LEAF_COMPOSER_SCOPE_MISSING');
          expect(screen.getByTestId('text-input')).toBeDisabled();
          expect(ask).not.toHaveBeenCalled();
        }
        expect(binding).toHaveBeenCalledTimes(1);
      } finally {
        view.unmount();
        view.queryClient.clear();
      }
    },
  );
});

describe('ChatForm URL submission', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    ask.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('exposes only bounded composer diagnostics for an available provider endpoint', () => {
    mountComposer(initialConversation, { query: '' });

    const textarea = screen.getByTestId('text-input');
    expect(textarea).toBeEnabled();
    expect(textarea).toHaveAttribute('data-leaf-composer-disabled-reasons', 'ready');
    expect(textarea).toHaveAttribute('data-leaf-composer-endpoint-category', 'provider');
  });

  it('identifies the user-key gate without exposing the key or model name', () => {
    const userKeyQuery = jest
      .spyOn(dataService, 'userKeyQuery')
      .mockRejectedValue(
        Object.assign(new Error('User key not found'), { response: { status: 404 } }),
      );
    mountComposer(initialConversation, {
      query: '',
      userProvideKey: true,
      userKeyMissing: true,
    });

    const textarea = screen.getByTestId('text-input');
    expect(textarea).toBeDisabled();
    expect(textarea).toHaveAttribute('data-leaf-composer-disabled-reasons', 'requires-key');
    expect(textarea).toHaveAttribute('data-leaf-composer-endpoint-category', 'provider');
    expect(textarea.outerHTML).not.toContain('gpt-4o');
    return waitFor(() => expect(userKeyQuery).toHaveBeenCalledWith(EModelEndpoint.openAI));
  });

  it('identifies the assistant-selection gate without exposing the assistant ID', () => {
    mountComposer(
      {
        ...initialConversation,
        endpoint: EModelEndpoint.assistants,
        assistant_id: undefined,
      },
      { query: '' },
    );

    const textarea = screen.getByTestId('text-input');
    expect(textarea).toBeDisabled();
    expect(textarea).toHaveAttribute('data-leaf-composer-disabled-reasons', 'invalid-assistant');
    expect(textarea).toHaveAttribute('data-leaf-composer-endpoint-category', 'assistant');
    expect(textarea.outerHTML).not.toContain('asst_');
  });

  it('processes a queued prompt URL after ordinary conversation navigation without remounting', async () => {
    const source = { ...initialConversation, conversationId: 'source-chat' };
    const view = mountComposer(source, { query: '' });
    await act(async () => jest.advanceTimersByTime(100));
    const destinationAsk = jest.fn();
    await act(async () => {
      view.navigate('/c/new?prompt=queued+words&submit=true');
      view.rerender(<Harness conversation={source} routePending onAsk={destinationAsk} />);
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(destinationAsk).not.toHaveBeenCalled();
    await act(async () => {
      view.rerender(<Harness conversation={initialConversation} onAsk={destinationAsk} />);
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(destinationAsk).toHaveBeenCalledTimes(1);
    expect(destinationAsk).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'queued words' }),
      expect.anything(),
    );
    expect(view.getLocation().search).toBe('');
    expect(ask).not.toHaveBeenCalled();
  });

  it('processes a new agent URL once after a previous URL request has completed', async () => {
    const view = mountComposer(initialConversation, { query: 'q=first&submit=true' });
    await act(async () => jest.advanceTimersByTime(100));
    expect(ask).toHaveBeenCalledTimes(1);
    await act(async () => view.navigate('/c/new?agent_id=agent_test&q=second&submit=true'));
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByTestId('text-input')).toHaveValue('second');
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    await act(async () => {
      view.rerender(
        <Harness
          conversation={{
            ...initialConversation,
            endpoint: EModelEndpoint.agents,
            agent_id: 'agent_test',
            model: undefined,
          }}
        />,
      );
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'second' }),
      expect.anything(),
    );
    await act(async () => jest.advanceTimersByTime(4000));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(view.getLocation().search).toBe('');
  });

  it('replaces a pending URL request without replaying its timeout into the new request', async () => {
    const view = mountComposer(initialConversation, {
      query: 'agent_id=missing&q=old&submit=true',
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByTestId('text-input')).toHaveValue('old');
    await act(async () => view.navigate('/c/new?q=new&submit=true'));
    await act(async () => jest.advanceTimersByTime(100));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'new' }), expect.anything());
    await act(async () => jest.advanceTimersByTime(4000));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
    expect(view.getLocation().search).toBe('');
  });

  it.each(['chat-a', 'chat-b'])(
    'waits for route reconciliation while %s remains in the store',
    async (sourceId) => {
      const source = { ...initialConversation, conversationId: sourceId };
      setDraft({ id: sourceId, value: 'source draft' });
      const view = mountComposer(source, {
        pathname: '/c/chat-b',
        query: 'endpoint=openAI&q=hi&submit=true',
        routePending: true,
      });
      await act(async () => jest.advanceTimersByTime(6000));
      expect(ask).not.toHaveBeenCalled();
      expect(newConversation).not.toHaveBeenCalled();
      expect(screen.getByTestId('text-input')).toHaveValue('source draft');
      expect(view.getLocation().search).toContain('q=hi');
      const destinationAsk = jest.fn();
      await act(async () => {
        view.rerender(
          <Harness
            conversation={{ ...initialConversation, conversationId: 'chat-b' }}
            onAsk={destinationAsk}
          />,
        );
      });
      await act(async () => jest.advanceTimersByTime(100));
      expect(destinationAsk).toHaveBeenCalledTimes(1);
      expect(destinationAsk).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'hi' }),
        expect.anything(),
      );
      expect(ask).not.toHaveBeenCalled();
      expect(getDraft(sourceId)).toBe('source draft');
    },
  );

  it.each(['', 'old draft'])(
    'persists an unsent URL prompt over settled draft %p',
    async (oldDraft) => {
      const source = { ...initialConversation, conversationId: 'source-chat' };
      setDraft({ id: source.conversationId, value: oldDraft });
      const view = mountComposer(source, { query: 'q=hi' });
      await act(async () => jest.advanceTimersByTime(100));
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      expect(getDraft(source.conversationId)).toBe('hi');
      await act(async () => {
        view.navigate('/c/other-chat');
        view.rerender(
          <Harness conversation={{ ...initialConversation, conversationId: 'other-chat' }} />,
        );
      });
      await act(async () => {
        view.navigate('/c/source-chat');
        view.rerender(<Harness conversation={source} />);
      });
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      expect(ask).not.toHaveBeenCalled();
    },
  );

  it.each(['timeout', 'refusal'])(
    'persists a URL prompt after %s without native input',
    async (outcome) => {
      setDraft({ id: getNewConversationDraftId(), value: 'old draft' });
      const source =
        outcome === 'refusal'
          ? {
              ...initialConversation,
              endpoint: EModelEndpoint.agents,
              agent_id: 'agent_test',
              model: undefined,
            }
          : initialConversation;
      if (outcome === 'refusal') {
        ask.mockReturnValueOnce(false);
      }
      const view = mountComposer(source);
      await act(async () => jest.advanceTimersByTime(100));
      if (outcome === 'timeout') {
        await act(async () => jest.advanceTimersByTime(3000));
      }
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      expect(getDraft(getNewConversationDraftId())).toBe('hi');
      await act(async () => {
        view.navigate('/c/other-chat');
        view.rerender(
          <Harness conversation={{ ...initialConversation, conversationId: 'other-chat' }} />,
        );
      });
      await act(async () => {
        view.navigate('/c/new');
        view.rerender(<Harness conversation={source} />);
      });
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      expect(ask).toHaveBeenCalledTimes(outcome === 'refusal' ? 1 : 0);
    },
  );

  it('holds live-run composer actions during URL preparation while leaving Stop available', async () => {
    mountComposer(
      { ...initialConversation, conversationId: 'existing-live-chat' },
      {
        query: 'endpoint=openAI&model=unavailable-model&q=hi&submit=true',
        liveRun: true,
      },
    );
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(screen.getByTestId('during-run-send-button')).toBeDisabled();
    expect(screen.queryByTestId('interrupt-steer-button')).not.toBeInTheDocument();
    const stop = screen.getByRole('button', { name: 'Stop generating' });
    expect(stop).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('during-run-send-button'));
      fireEvent.submit(screen.getByTestId('text-input').closest('form') as HTMLFormElement);
      fireEvent.keyDown(screen.getByTestId('text-input'), {
        key: 'Enter',
        ctrlKey: true,
        shiftKey: true,
      });
    });
    expect(transport.steer).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    await act(async () => fireEvent.click(stop));
    expect(stopGeneration).toHaveBeenCalledTimes(1);
    expect(transport.steer).not.toHaveBeenCalled();
  });

  it('disables the microphone while URL settings are preparing and re-enables it on timeout', async () => {
    mountComposer(initialConversation, { speechSettingsInitialized: true });
    expect(screen.getByRole('button', { name: 'Use microphone' })).not.toBeDisabled();
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByRole('button', { name: 'Use microphone' })).toBeDisabled();
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByRole('button', { name: 'Use microphone' })).not.toBeDisabled();
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(ask).not.toHaveBeenCalled();
  });

  it('disables recording send during URL preparation without disabling stop', async () => {
    const recorderDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
    const devicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const audioContextDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
    const tracks: jest.Mock[] = [];
    class TestRecorder extends EventTarget {
      static isTypeSupported = () => true;

      state: RecordingState = 'inactive';

      start() {
        this.state = 'recording';
      }

      stop() {
        this.state = 'inactive';
        this.dispatchEvent(new Event('stop'));
      }
    }
    class TestAudioContext {
      state: AudioContextState = 'running';

      close() {
        this.state = 'closed';
        return Promise.resolve();
      }

      createMediaStreamSource() {
        return { connect: () => undefined };
      }

      createAnalyser() {
        return { fftSize: 1024, getByteTimeDomainData: (buffer: Uint8Array) => buffer.fill(128) };
      }
    }
    Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: TestRecorder });
    Object.defineProperty(globalThis, 'AudioContext', {
      configurable: true,
      value: TestAudioContext,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const stop = jest.fn();
          tracks.push(stop);
          return { getTracks: () => [{ stop }] };
        },
      },
    });
    setDraft({ id: getNewConversationDraftId(), value: 'unsent draft' });
    const view = mountComposer(initialConversation, { speechSettingsInitialized: true });
    try {
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'Use microphone' })),
      );
      expect(screen.getByRole('button', { name: 'Stop' })).not.toBeDisabled();
      expect(screen.getByRole('button', { name: 'Send message' })).not.toBeDisabled();
      await act(async () => jest.advanceTimersByTime(100));
      expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Stop' })).not.toBeDisabled();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop' })));
      expect(tracks[0]).toHaveBeenCalledTimes(1);
      expect(ask).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      if (recorderDescriptor)
        Object.defineProperty(globalThis, 'MediaRecorder', recorderDescriptor);
      else Reflect.deleteProperty(globalThis, 'MediaRecorder');
      if (devicesDescriptor) Object.defineProperty(navigator, 'mediaDevices', devicesDescriptor);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
      if (audioContextDescriptor)
        Object.defineProperty(globalThis, 'AudioContext', audioContextDescriptor);
      else Reflect.deleteProperty(globalThis, 'AudioContext');
    }
  });

  it('shows the prompt and Sending status while blocking duplicate manual sends', async () => {
    mountComposer();
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(screen.getByTestId('text-input')).toBeDisabled();
    expect(screen.getByTestId('send-button')).toBeDisabled();
    expect(screen.getByText('Sending...')).toHaveAttribute('role', 'status');
    await act(async () => {
      fireEvent.submit(screen.getByTestId('text-input').closest('form') as HTMLFormElement);
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('keeps the draft and explains a timeout instead of sending to a different agent', async () => {
    mountComposer();
    await act(async () => jest.advanceTimersByTime(100));
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(screen.getByText(/Chat settings could not be applied/)).toHaveAttribute(
      'role',
      'status',
    );
    expect(ask).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.submit(screen.getByTestId('text-input').closest('form') as HTMLFormElement);
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
  });

  it.each(['', 'unrelated saved message'])(
    'preserves the URL prompt when the new conversation restores draft %p',
    async (savedText) => {
      setDraft({ id: getNewConversationDraftId(), value: savedText });
      const view = mountComposer({
        ...initialConversation,
        conversationId: 'existing-assistants-chat',
        endpoint: EModelEndpoint.assistants,
        assistant_id: 'asst_test',
      });
      await act(async () => jest.advanceTimersByTime(100));
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      view.rerender(
        <Harness
          conversation={{
            ...initialConversation,
            endpoint: EModelEndpoint.agents,
            agent_id: 'agent_test',
            model: undefined,
          }}
        />,
      );
      await act(async () => Promise.resolve());
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
    },
  );

  it.each([EModelEndpoint.openAI, EModelEndpoint.agents])(
    'cancels the URL request when navigating to another %s chat',
    async (endpoint) => {
      setDraft({ id: 'other-chat', value: 'destination draft' });
      const view = mountComposer();
      await act(async () => jest.advanceTimersByTime(100));
      await act(async () => {
        view.navigate('/c/other-chat');
        view.rerender(
          <Harness
            conversation={{
              ...initialConversation,
              conversationId: 'other-chat',
              endpoint,
              ...(endpoint === EModelEndpoint.agents ? { agent_id: 'agent_test' } : {}),
            }}
          />,
        );
      });
      expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
      expect(screen.getByTestId('text-input')).not.toBeDisabled();
      expect(screen.queryByText('Sending...')).not.toBeInTheDocument();
      expect(ask).not.toHaveBeenCalled();
      await act(async () => jest.advanceTimersByTime(4000));
      expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
      expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
      expect(ask).not.toHaveBeenCalled();
    },
  );

  it.each(['', 'original unsent draft'])(
    'preserves the departing chat draft %p when a URL prompt starts another chat',
    async (sourceDraft) => {
      const sourceConversation = {
        ...initialConversation,
        conversationId: 'existing-chat',
        endpoint: EModelEndpoint.assistants,
        assistant_id: 'asst_test',
      };
      setDraft({ id: sourceConversation.conversationId, value: sourceDraft });
      const view = mountComposer(sourceConversation);
      expect(screen.getByTestId('text-input')).toHaveValue(sourceDraft);
      await act(async () => jest.advanceTimersByTime(100));
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      await act(async () => {
        view.navigate('/c/new?agent_id=agent_test&q=hi&submit=true');
        view.rerender(
          <Harness
            conversation={{
              ...initialConversation,
              endpoint: EModelEndpoint.agents,
              agent_id: 'agent_test',
              model: undefined,
            }}
          />,
        );
      });
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
      expect(getDraft(sourceConversation.conversationId) ?? '').toBe(sourceDraft);
      await act(async () => {
        view.navigate('/c/existing-chat');
        view.rerender(<Harness conversation={sourceConversation} />);
      });
      expect(screen.getByTestId('text-input')).toHaveValue(sourceDraft);
    },
  );

  it('preserves the source draft if the URL request is cancelled before its switch completes', async () => {
    const sourceConversation = {
      ...initialConversation,
      conversationId: 'existing-chat',
      endpoint: EModelEndpoint.assistants,
      assistant_id: 'asst_test',
    };
    setDraft({ id: sourceConversation.conversationId, value: 'original unsent draft' });
    setDraft({ id: 'other-chat', value: 'destination draft' });
    const view = mountComposer(sourceConversation);
    await act(async () => jest.advanceTimersByTime(100));
    await act(async () => {
      view.navigate('/c/other-chat');
      view.rerender(
        <Harness conversation={{ ...initialConversation, conversationId: 'other-chat' }} />,
      );
    });
    expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
    expect(getDraft(sourceConversation.conversationId)).toBe('original unsent draft');
    expect(ask).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(4000));
    expect(getDraft(sourceConversation.conversationId)).toBe('original unsent draft');
  });

  it.each([null, 'project-one'])(
    'submits changed settings in an existing conversation with project %p',
    async (chatProjectId) => {
      const conversation = {
        ...initialConversation,
        conversationId: 'existing-chat',
        chatProjectId,
      };
      const view = mountComposer(conversation, {
        query: 'endpoint=openAI&model=gpt-4.1&q=hi&submit=true',
      });
      await act(async () => jest.advanceTimersByTime(100));
      expect(newConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          template: expect.objectContaining({ conversationId: 'existing-chat', chatProjectId }),
          preset: expect.objectContaining({ model: 'gpt-4.1' }),
        }),
      );
      expect(screen.getByTestId('text-input')).toHaveValue('hi');
      expect(screen.getByText('Sending...')).toBeInTheDocument();
      expect(ask).not.toHaveBeenCalled();
      await act(async () => {
        view.rerender(<Harness conversation={{ ...conversation, model: 'gpt-4.1' }} />);
      });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
      expect(view.getLocation().pathname).toBe('/c/existing-chat');
      expect(view.getLocation().search).toBe('');
      await act(async () => jest.advanceTimersByTime(4000));
      expect(ask).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
    },
  );

  it('retains timeout guidance for unapplied settings in an existing project conversation', async () => {
    const conversation = {
      ...initialConversation,
      conversationId: 'existing-chat',
      chatProjectId: 'project-one',
    };
    const view = mountComposer(conversation, {
      query: 'endpoint=openAI&model=gpt-4.1&q=hi&submit=true',
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(screen.getByText(/Chat settings could not be applied/)).toBeInTheDocument();
    expect(getDraft(conversation.conversationId)).toBe('hi');
    expect(view.getLocation().search).toBe('');
    expect(ask).not.toHaveBeenCalled();
  });

  it('cancels when the existing conversation project changes before settings apply', async () => {
    const conversation = {
      ...initialConversation,
      conversationId: 'existing-chat',
      chatProjectId: 'project-one',
    };
    const view = mountComposer(conversation, {
      query: 'endpoint=openAI&model=gpt-4.1&q=hi&submit=true',
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    await act(async () => {
      view.rerender(
        <Harness
          conversation={{ ...conversation, model: 'gpt-4.1', chatProjectId: 'project-two' }}
        />,
      );
    });
    expect(screen.queryByText('Sending...')).not.toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(4000));
    expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
    expect(view.getLocation().search).toContain('submit=true');
    expect(ask).not.toHaveBeenCalled();
  });

  it('clears settled setup guidance when leaving for another chat', async () => {
    setDraft({ id: 'other-chat', value: 'destination draft' });
    const view = mountComposer();
    await act(async () => jest.advanceTimersByTime(3100));
    expect(screen.getByText(/Chat settings could not be applied/)).toBeInTheDocument();
    await act(async () => {
      view.navigate('/c/other-chat');
      view.rerender(
        <Harness conversation={{ ...initialConversation, conversationId: 'other-chat' }} />,
      );
    });
    expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
    expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
  });

  it('allows its own URL-preserving switch from an existing chat to a new one', async () => {
    const view = mountComposer({
      ...initialConversation,
      conversationId: 'existing-chat',
      endpoint: EModelEndpoint.assistants,
      assistant_id: 'asst_test',
    });
    await act(async () => jest.advanceTimersByTime(100));
    await act(async () => {
      view.navigate('/c/new?agent_id=agent_test&q=hi&submit=true');
      view.rerender(
        <Harness
          conversation={{
            ...initialConversation,
            endpoint: EModelEndpoint.agents,
            agent_id: 'agent_test',
            model: undefined,
          }}
        />,
      );
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
  });

  it.each(['', 'unrelated saved draft'])(
    'submits across the inherited project rewrite with destination draft %p',
    async (savedText) => {
      setDraft({ id: getNewConversationDraftId(), value: savedText });
      const view = mountComposer({
        ...initialConversation,
        conversationId: 'existing-chat',
        chatProjectId: 'project-one',
        endpoint: EModelEndpoint.assistants,
        assistant_id: 'asst_test',
      });
      await act(async () => jest.advanceTimersByTime(100));
      expect(newConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          template: expect.objectContaining({ chatProjectId: 'project-one' }),
        }),
      );
      await act(async () => {
        view.navigate('/c/new?agent_id=agent_test&q=hi&submit=true&projectId=project-one');
        view.rerender(
          <Harness
            conversation={{
              ...initialConversation,
              endpoint: EModelEndpoint.agents,
              agent_id: 'agent_test',
              model: undefined,
              chatProjectId: 'project-one',
            }}
          />,
        );
      });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
      expect(view.getLocation().search).toBe('?projectId=project-one');
      await act(async () => jest.advanceTimersByTime(4000));
      expect(ask).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Chat settings could not be applied/)).not.toBeInTheDocument();
    },
  );

  it('preserves the inherited project during setup-timeout URL cleanup', async () => {
    const view = mountComposer({
      ...initialConversation,
      conversationId: 'existing-chat',
      chatProjectId: 'project-one',
      endpoint: EModelEndpoint.assistants,
      assistant_id: 'asst_test',
    });
    await act(async () => jest.advanceTimersByTime(100));
    await act(async () => {
      view.navigate('/c/new?agent_id=agent_test&q=hi&submit=true&projectId=project-one');
      view.rerender(
        <Harness conversation={{ ...initialConversation, chatProjectId: 'project-one' }} />,
      );
    });
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByTestId('text-input')).toHaveValue('hi');
    expect(screen.getByText(/Chat settings could not be applied/)).toBeInTheDocument();
    expect(view.getLocation().search).toBe('?projectId=project-one');
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects an unrelated project rewrite even when it retains the submission query', async () => {
    const view = mountComposer({
      ...initialConversation,
      conversationId: 'existing-chat',
      chatProjectId: 'project-one',
      endpoint: EModelEndpoint.assistants,
      assistant_id: 'asst_test',
    });
    await act(async () => jest.advanceTimersByTime(100));
    setDraft({ id: getNewConversationDraftId(), value: 'destination draft' });
    await act(async () => {
      view.navigate('/c/new?agent_id=agent_test&q=hi&submit=true&projectId=project-two');
      view.rerender(
        <Harness
          conversation={{
            ...initialConversation,
            endpoint: EModelEndpoint.agents,
            agent_id: 'agent_test',
            model: undefined,
            chatProjectId: 'project-two',
          }}
        />,
      );
    });
    expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
    expect(screen.getByTestId('text-input')).not.toBeDisabled();
    await act(async () => jest.advanceTimersByTime(4000));
    expect(view.getLocation().search).toContain('projectId=project-two');
    expect(screen.getByTestId('text-input')).toHaveValue('destination draft');
    expect(ask).not.toHaveBeenCalled();
  });

  it('sends the visible prompt once when the requested agent reaches the conversation', async () => {
    const view = mountComposer();
    await act(async () => jest.advanceTimersByTime(100));
    view.rerender(
      <Harness
        conversation={{
          ...initialConversation,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent_test',
          model: undefined,
        }}
      />,
    );
    await act(async () => Promise.resolve());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }), expect.anything());
    expect(screen.queryByText('Sending...')).not.toBeInTheDocument();
    await act(async () => jest.advanceTimersByTime(4000));
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
