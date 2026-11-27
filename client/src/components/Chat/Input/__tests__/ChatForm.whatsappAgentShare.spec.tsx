import React, { useMemo, useState } from 'react';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { Provider as JotaiProvider, createStore, getDefaultStore, useAtom } from 'jotai';
import { filesFamily, isSubmittingFamily, resetSubmitting } from '@librechat/chat/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { ToastContext } from '@librechat/client';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { BrowserRouter as Router } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryKeys, EModelEndpoint } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TFile, TFileUpload, TConversation } from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import {
  whatsappAgentShareAtom,
  whatsappAgentShareCompletionAtom,
} from '~/data-provider/Leaf/whatsappAgentShare';
import AgentShareCompletionDialog from '~/components/Leaf/WhatsApp/AgentShareCompletionDialog';
import { startupConfigKey } from '~/data-provider/Endpoints/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { AuthContextProvider } from '~/hooks/AuthContext';
import translation from '~/locales/en/translation.json';
import { useChatActions } from '~/hooks/Chat/facade';
import ChatForm from '../ChatForm';
import '~/Providers/SteerHostContext';

const mockShowToast = jest.fn();
const mockOpenSpecialAgent = jest.fn();
const mockAsk = jest.fn();
const failureText = 'PRIVATE_PROVIDER_ERROR_SHOULD_NOT_BE_SHOWN';
const accountId = '11111111-1111-4111-8111-111111111111';
const chatId = 'source-chat@s.whatsapp.net';
const returnTo = `/whatsapp?${new URLSearchParams({ accountId, chatId, source: 'chat' })}`;
const filexReturnTo = '/files?projectId=764';
const file = {
  file_id: 'shared-file',
  temp_file_id: 'shared-temp-file',
  user: 'test-user',
  bytes: 12,
  embedded: false,
  filename: 'proposal.pdf',
  filepath: '/uploads/proposal.pdf',
  object: 'file' as const,
  type: 'application/pdf',
  usage: 0,
  size: 12,
} as TFileUpload;
const conversation = {
  conversationId: 'conversation-1',
  endpoint: EModelEndpoint.agents,
  agent_id: 'special-agent-a',
  leafFixedAssistant: true,
  title: 'Finance Agent',
} as TConversation;
const store = createStore();
const i18n = i18next.createInstance();

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));
jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('~/hooks/Chat/facade', () => ({
  ...jest.requireActual('~/hooks/Chat/facade'),
  useChatActions: jest.fn(),
}));
jest.mock('~/hooks/Agents/useCodeApprovalMode', () => ({
  __esModule: true,
  ...jest.requireActual('~/hooks/Agents/useCodeApprovalMode'),
  default: () => ({
    available: true,
    modes: ['ask', 'acceptEdits'],
    selected: 'ask',
  }),
}));
jest.mock('~/hooks/Chat/useSteering', () => ({
  __esModule: true,
  default: () => ({
    interruptSteer: jest.fn(() => false),
    effectiveAction: 'stop',
    queueFromComposer: jest.fn(),
    steerFromComposer: jest.fn(),
    duringRunActive: false,
    submitDuringRun: jest.fn(),
    canControlGeneration: false,
    enabled: false,
    canSteer: false,
    pendingReasoningOverride: null,
  }),
}));

const useSpecialAgentMock = jest.mocked(useSpecialAgent);
const useChatActionsMock = jest.mocked(useChatActions);

function Harness() {
  const [files, setFiles] = useAtom(filesFamily(0));
  const [isSubmitting] = useAtom(isSubmittingFamily(0));
  const [, setFilesLoading] = useState(false);
  const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  const chatHelpers = useMemo(
    () =>
      ({
        index: 0,
        conversation,
        setConversation: () => undefined,
        files,
        setFiles,
        isSubmitting,
        setIsSubmitting: () => undefined,
        filesLoading: false,
        setFilesLoading,
        newConversation: () => undefined,
        handleStopGenerating: () => undefined,
        stopGenerating: () => undefined,
        getMessages: () => undefined,
        setMessages: () => undefined,
        ask: mockAsk,
        submissionReady: true,
        canSubmit: () => true,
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
      }) as unknown as React.ContextType<typeof ChatContext>,
    [files, setFiles, isSubmitting],
  );
  const [completion] = useAtom(whatsappAgentShareCompletionAtom);

  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <ChatForm index={0} isLandingPage={false} footerBelow={false} centerFormOnLanding={false} />
        {completion && (
          <AgentShareCompletionDialog completion={completion} close={() => undefined} />
        )}
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function renderHarness() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData([QueryKeys.messages, conversation.conversationId], []);
  queryClient.setQueryData<TFile[]>([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.fileConfig], {});
  queryClient.setQueryData([QueryKeys.tokenConfig], {});
  queryClient.setQueryData([QueryKeys.customConfigSpeech], {});
  queryClient.setQueryData([QueryKeys.toolFavorites], []);
  queryClient.setQueryData([QueryKeys.toolAuth, 'web_search'], { authenticated: false });
  queryClient.setQueryData([QueryKeys.skillStates], {});
  queryClient.setQueryData(startupConfigKey(true), { modelSpecs: { list: [] } });
  queryClient.setQueryData(startupConfigKey(false), { modelSpecs: { list: [] } });
  queryClient.setQueryData([QueryKeys.name, EModelEndpoint.agents], { expiresAt: '' });
  queryClient.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.agents]: { order: 0 } });

  return render(
    <I18nextProvider i18n={i18n}>
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          <RecoilRoot initializeState={() => getDefaultStore().set(isSubmittingFamily(0), false)}>
            <Router>
              <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
                <ToastContext.Provider value={{ showToast: mockShowToast }}>
                  <DndProvider backend={HTML5Backend}>
                    <Harness />
                  </DndProvider>
                </ToastContext.Provider>
              </AuthContextProvider>
            </Router>
          </RecoilRoot>
        </QueryClientProvider>
      </JotaiProvider>
    </I18nextProvider>,
  );
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  store.set(whatsappAgentShareCompletionAtom, null);
  store.set(whatsappAgentShareAtom, {
    id: 'share-1',
    masterAgentId: 'master-agent',
    accountId,
    chatId,
    returnTo,
    targets: [
      { agentId: 'special-agent-a', name: 'Finance Agent', file },
      { agentId: 'special-agent-b', name: 'Operations Agent', file },
    ],
    index: 0,
    phase: 'running',
  });
  useSpecialAgentMock.mockReturnValue(mockOpenSpecialAgent);
  useChatActionsMock.mockReturnValue({
    status: 'error',
    error: failureText,
  } as unknown as ReturnType<typeof useChatActions>);
  mockOpenSpecialAgent.mockReset();
  mockAsk.mockReset();
  mockShowToast.mockReset();
});

afterEach(() => {
  store.set(whatsappAgentShareCompletionAtom, null);
  store.set(whatsappAgentShareAtom, null);
  store.set(isSubmittingFamily(0), false);
  resetSubmitting(getDefaultStore());
  getDefaultStore().set(filesFamily(0), new Map());
});

test('stops after an Agent response error and shows a safe incomplete result', async () => {
  renderHarness();

  await waitFor(() => expect(store.get(whatsappAgentShareAtom)).toBeNull());
  expect(store.get(whatsappAgentShareCompletionAtom)).toMatchObject({
    delivered: [],
    pending: [
      { agentId: 'special-agent-a', name: 'Finance Agent' },
      { agentId: 'special-agent-b', name: 'Operations Agent' },
    ],
    sendFailed: true,
  });
  expect(JSON.stringify(store.get(whatsappAgentShareCompletionAtom))).not.toContain(failureText);
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
  expect(
    await screen.findByRole('heading', { name: 'The Agent could not read the attachment' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The Agent could not read the attachment. The conversation has been kept for you to review.',
  );
  expect(screen.queryByText(failureText)).not.toBeInTheDocument();
});

test('returns to FileX after the server accepts the prompt without waiting for the Agent reply', async () => {
  store.set(whatsappAgentShareAtom, {
    id: 'filex-share-1',
    accountId,
    chatId: 'filex',
    returnTo: filexReturnTo,
    targets: [
      {
        agentId: 'special-agent-a',
        name: 'Finance Agent',
        message: 'Read the linked FileX document.',
      },
    ],
    index: 0,
    phase: 'accepted',
  });
  store.set(isSubmittingFamily(0), true);
  useChatActionsMock.mockReturnValue({
    status: 'submitted',
    error: undefined,
  } as unknown as ReturnType<typeof useChatActions>);

  renderHarness();

  expect(await screen.findByRole('heading', { name: 'Attachment shared' })).toBeInTheDocument();
  expect(store.get(whatsappAgentShareAtom)).toBeNull();
  expect(store.get(whatsappAgentShareCompletionAtom)).toMatchObject({
    chatId: 'filex',
    delivered: [{ agentId: 'special-agent-a', name: 'Finance Agent' }],
    pending: [],
  });
  expect(window.location.pathname + window.location.search).toBe(filexReturnTo);
});

test('submits FileX share content without WhatsApp conversation or media boilerplate', async () => {
  const filexMessage =
    'The user shared a FileX file. [Open the original](http://localhost/files/open?projectId=764).';
  store.set(whatsappAgentShareAtom, {
    id: 'filex-share-submit',
    accountId,
    chatId: 'filex',
    returnTo: filexReturnTo,
    sourceMediaUrl: '/api/auth/leaf/whatsapp/accounts/account/chats/chat/messages/message/media',
    targets: [{ agentId: 'special-agent-a', name: 'Finance Agent', message: filexMessage }],
    index: 0,
    phase: 'ready',
  });
  useChatActionsMock.mockReturnValue({
    status: 'submitted',
    error: undefined,
  } as unknown as ReturnType<typeof useChatActions>);

  renderHarness();

  await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(1));
  const [submission] = mockAsk.mock.calls[0] as [{ text: string }];
  expect(submission.text).toBe(filexMessage);
  expect(submission.text).not.toContain('WhatsApp');
  expect(submission.text).not.toContain('/messages/message/media');
});

test('submits WhatsApp Agent prompts with the original conversation and media links', async () => {
  const sourceMediaUrl =
    '/api/auth/leaf/whatsapp/accounts/account/chats/chat/messages/message/media';
  store.set(whatsappAgentShareAtom, {
    id: 'whatsapp-share-submit',
    accountId,
    chatId,
    returnTo,
    sourceMediaUrl,
    targets: [
      { agentId: 'special-agent-a', name: 'Finance Agent', message: 'Review the attachment.' },
    ],
    index: 0,
    phase: 'ready',
  });
  useChatActionsMock.mockReturnValue({
    status: 'submitted',
    error: undefined,
  } as unknown as ReturnType<typeof useChatActions>);

  renderHarness();

  await waitFor(() => expect(mockAsk).toHaveBeenCalledTimes(1));
  const [submission] = mockAsk.mock.calls[0] as [{ text: string }];
  expect(submission.text).toContain('[Open the original WhatsApp conversation]');
  expect(submission.text).toContain('[Open the original WhatsApp attachment]');
  expect(submission.text).toContain(sourceMediaUrl);
});

test('shows the Agent chat opening handoff immediately for a FileX share', () => {
  store.set(whatsappAgentShareAtom, null);
  store.set(whatsappAgentShareCompletionAtom, {
    accountId,
    chatId: 'filex',
    returnTo: filexReturnTo,
    delivered: [],
    pending: [{ agentId: 'special-agent-a', name: 'Finance Agent' }],
    opening: true,
  });

  renderHarness();

  expect(screen.getByRole('heading', { name: 'Opening Agent chat' })).toBeInTheDocument();
  expect(
    screen.getByText('Opening a chat with Finance Agent. The selected files will be sent there.'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Open .* chat/ })).not.toBeInTheDocument();
});
