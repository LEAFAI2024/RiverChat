import React, { useMemo, useState } from 'react';
import { getDefaultStore, useAtom } from 'jotai';
import { filesFamily, isSubmittingFamily, resetSubmitting } from '@librechat/chat/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { ToastContext } from '@librechat/client';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { BrowserRouter as Router } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryKeys, EModelEndpoint } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TFile, TConversation } from 'librechat-data-provider';
import type { SelectedReference } from '../../Selection/work';
import type { ChatFormValues } from '~/common';
import { WorkSelectionProvider, useWorkSelection } from '../../Selection/context';
import useAskAnswerMode from '~/hooks/Input/useAskAnswerMode';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { AuthContextProvider } from '~/hooks/AuthContext';
import ChatForm from '../ChatForm';
import '~/Providers/SteerHostContext';

jest.mock('~/hooks/Input/useAskAnswerMode', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const mockedUseAskAnswerMode = jest.mocked(useAskAnswerMode);
const mockSubmitAnswerText = jest.fn(() => true);
const mockAsk = jest.fn();
const mockShowToast = jest.fn();

const conversation = {
  conversationId: 'conversation-1',
  endpoint: EModelEndpoint.agents,
  agent_id: 'agent-1',
  title: 'Code',
} as TConversation;

const selectedChat: SelectedReference = {
  kind: 'whatsapp_chat',
  accountId: '11111111-1111-4111-8111-111111111111',
  chatId: 'chat-1',
  label: 'Resident chat',
};

function SelectionSeeder() {
  const selection = useWorkSelection();
  const seeded = React.useRef(false);
  React.useEffect(() => {
    if (!selection || seeded.current) {
      return;
    }
    seeded.current = true;
    selection?.toggle(selectedChat);
  }, [selection]);
  return null;
}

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

  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <ChatForm index={0} isLandingPage={false} footerBelow={false} centerFormOnLanding={false} />
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function renderComposer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData<TFile[]>([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.agents]: { order: 0 } });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot initializeState={() => getDefaultStore().set(isSubmittingFamily(0), false)}>
        <Router>
          <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
            <ToastContext.Provider value={{ showToast: mockShowToast }}>
              <DndProvider backend={HTML5Backend}>
                <WorkSelectionProvider userId="test-user">
                  <SelectionSeeder />
                  <Harness />
                </WorkSelectionProvider>
              </DndProvider>
            </ToastContext.Provider>
          </AuthContextProvider>
        </Router>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

describe('ChatForm answer-mode reference selection', () => {
  beforeEach(() => {
    localStorage.clear();
    mockAsk.mockClear();
    mockShowToast.mockClear();
    mockSubmitAnswerText.mockClear();
    mockSubmitAnswerText.mockReturnValue(true);
    mockedUseAskAnswerMode.mockReturnValue({
      active: true,
      batchMode: false,
      composerAnswers: true,
      composerLocked: false,
      draftId: null,
      otherLabel: null,
      handleComposerKeyDown: () => false,
      submitText: mockSubmitAnswerText,
    } as unknown as ReturnType<typeof useAskAnswerMode>);
  });

  afterEach(() => {
    resetSubmitting(getDefaultStore());
    getDefaultStore().set(filesFamily(0), new Map());
  });

  test('blocks Answer Mode while preserving selected WhatsApp references and draft text', async () => {
    renderComposer();
    const input = await screen.findByTestId('text-input');
    fireEvent.change(input, { target: { value: 'The issue is resolved.' } });
    fireEvent.submit(input.closest('form')!);

    expect(mockSubmitAnswerText).not.toHaveBeenCalled();
    expect(mockAsk).not.toHaveBeenCalled();
    expect(input).toHaveValue('The issue is resolved.');
    expect(await screen.findByText(/Resident chat/)).toBeInTheDocument();
    expect(mockShowToast).toHaveBeenCalledWith({
      message: 'Cannot use Answer Mode with WhatsApp recipients.',
      status: 'warning',
    });
  }, 20000);
});
