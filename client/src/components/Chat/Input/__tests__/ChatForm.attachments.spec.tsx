import React, { Profiler, useEffect, useMemo, useRef, useState } from 'react';
import '@testing-library/jest-dom';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { RecoilRoot, useRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { BrowserRouter as Router } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys, FileSources, EModelEndpoint } from 'librechat-data-provider';
import type { TFile, TFileUpload, TConversation } from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { AuthContextProvider } from '~/hooks/AuthContext';
import ChatForm from '../ChatForm';
import { WorkSelectionProvider, useWorkSelection } from '../../Selection/context';
import store from '~/store';

const mockUpload = jest.fn();
const mockShowToast = jest.fn();
const mockAsk = jest.fn(
  (_message: { text: string; overrideUserMessageId?: string }, _options?: unknown) => undefined,
);
const mockSubmitAnswerText = jest.fn((_text: string) => false);
const mockHandleComposerKeyDown = jest.fn(() => false);
const mockAnswerMode = {
  active: false,
  batchMode: false,
  composerAnswers: false,
  composerLocked: false,
  draftId: null as string | null,
  otherLabel: null as string | null,
  liveAsk: null,
  popoverVisible: false,
  submitText: mockSubmitAnswerText,
  handleComposerKeyDown: mockHandleComposerKeyDown,
};

jest.mock('~/hooks/Input/useAskAnswerMode', () => ({
  __esModule: true,
  default: () => mockAnswerMode,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('../AudioRecorder', () => {
  const ReactModule = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ ask }: { ask: (data: { text: string }) => unknown }) =>
      ReactModule.createElement('button', {
        type: 'button',
        'data-testid': 'voice-submit',
        onClick: () => ask({ text: 'Summarize the selected task' }),
      }),
  };
});

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      uploadImage: (...args: unknown[]) => mockUpload(...args),
      uploadFile: (...args: unknown[]) => mockUpload(...args),
    },
  };
});

const conversation = {
  conversationId: 'new',
  endpoint: EModelEndpoint.openAI,
  model: 'gpt-4o',
  title: 'New Chat',
} as TConversation;

const uploadResponse = {
  message: 'File uploaded',
  file_id: 'server-file-id',
  temp_file_id: 'temp-file-id',
  filename: 'cat.png',
  filepath: '/images/cat.png',
  type: 'image/png',
  bytes: 2048,
  height: 100,
  width: 100,
  source: FileSources.local,
  embedded: false,
} as unknown as TFileUpload;

const selectedTaskReference = {
  kind: 'task' as const,
  groupId: '764',
  id: 2022,
  sourceId: 'captured-task-2022',
  label: 'Task #2022',
};

const selectedWhatsAppReference = {
  kind: 'whatsapp_chat' as const,
  accountId: '11111111-1111-4111-8111-111111111111',
  chatId: '60123456789@s.whatsapp.net',
  label: 'Resident Chat',
};

function SelectTaskReferenceOnMount({
  includeWhatsAppReference,
}: {
  includeWhatsAppReference: boolean;
}) {
  const selection = useWorkSelection();
  const hasSelected = useRef(false);
  useEffect(() => {
    if (selection && !hasSelected.current) {
      hasSelected.current = true;
      selection.toggle(selectedTaskReference);
      if (includeWhatsAppReference) {
        selection.toggle(selectedWhatsAppReference);
      }
    }
  }, [selection, includeWhatsAppReference]);
  return null;
}

/** jsdom never decodes images; `decodes` mirrors a browser that can or cannot. */
let decodes = true;

class StubImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = 100;
  height = 100;
  set src(_value: string) {
    setTimeout(() => (decodes ? this.onload?.() : this.onerror?.()), 0);
  }
}

let commits = 0;

function Harness({ includeWhatsAppReference = false }: { includeWhatsAppReference?: boolean }) {
  const [files, setFiles] = useRecoilState(store.filesByIndex(0));
  const [isSubmitting] = useRecoilState(store.isSubmittingFamily(0));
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
        showPopover: false,
        setShowPopover: () => undefined,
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
        <WorkSelectionProvider userId="composer-test-user">
          <Profiler id="composer" onRender={() => (commits += 1)}>
            <ChatForm index={0} />
          </Profiler>
          <SelectTaskReferenceOnMount includeWhatsAppReference={includeWhatsAppReference} />
        </WorkSelectionProvider>
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function renderComposer({
  includeWhatsAppReference = false,
}: { includeWhatsAppReference?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData([QueryKeys.fileConfig], {});
  queryClient.setQueryData<TFile[]>([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.openAI]: { order: 0 } });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <Router>
          <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
            <DndProvider backend={HTML5Backend}>
              <Harness includeWhatsAppReference={includeWhatsAppReference} />
            </DndProvider>
          </AuthContextProvider>
        </Router>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

const sendButton = () => screen.getByTestId('send-button');
const attach = (container: HTMLElement, file: File) =>
  userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, file);
const image = () => new File(['image-bytes'], 'cat.png', { type: 'image/png' });

describe('ChatForm attachments', () => {
  beforeEach(() => {
    localStorage.clear();
    decodes = true;
    commits = 0;
    mockAnswerMode.active = false;
    mockAnswerMode.batchMode = false;
    mockAnswerMode.composerAnswers = false;
    mockAnswerMode.composerLocked = false;
    mockAnswerMode.draftId = null;
    mockAnswerMode.otherLabel = null;
    mockSubmitAnswerText.mockReset().mockReturnValue(false);
    mockHandleComposerKeyDown.mockReset().mockReturnValue(false);
    sessionStorage.clear();
    mockAsk.mockClear();
    mockShowToast.mockClear();
    global.URL.createObjectURL = jest.fn(() => 'blob:preview');
    global.URL.revokeObjectURL = jest.fn();
    (global as unknown as { Image: unknown }).Image = StubImage;
    mockUpload.mockReset();
    /** The server echoes the id the client sent back as `temp_file_id`. */
    mockUpload.mockImplementation((body: FormData) =>
      Promise.resolve({ ...uploadResponse, temp_file_id: body.get('file_id') as string }),
    );
  });

  test('keeps attachment controls on the left while retaining one-line text input', async () => {
    const { container } = renderComposer();
    const textarea = await screen.findByTestId('text-input');

    expect(textarea).toHaveAttribute('rows', '1');
    expect(textarea).toHaveStyle({ height: '40px' });
    expect(textarea.parentElement?.parentElement?.parentElement).toHaveClass('flex-col');
    expect(textarea.parentElement?.parentElement?.parentElement).not.toHaveClass('sm:flex-row');
    const attachmentInput = container.querySelector('input[type="file"]');
    expect(attachmentInput).toBeInTheDocument();
    if (!attachmentInput) throw new Error('Attachment input missing');
    expect(
      attachmentInput.compareDocumentPosition(sendButton()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(sendButton()).toBeInTheDocument();
  });

  test('includes selected source references when submitting a voice transcript', async () => {
    renderComposer();

    await userEvent.click(screen.getByTestId('voice-submit'));

    expect(mockAsk).toHaveBeenCalledTimes(1);
    const [message] = mockAsk.mock.calls[0];
    expect(message).toEqual(
      expect.objectContaining({
        text: 'Summarize the selected task\n\nSelected source references:\n- Group 764, Task #2022',
      }),
    );
  });

  test('blocks voice transcription when Answer Mode is active with WhatsApp recipients selected', async () => {
    mockAnswerMode.active = true;
    mockAnswerMode.composerAnswers = true;
    renderComposer({ includeWhatsAppReference: true });

    await userEvent.click(screen.getByTestId('voice-submit'));

    expect(mockAsk).not.toHaveBeenCalled();
    expect(mockSubmitAnswerText).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalledWith({
      message: 'Cannot use Answer Mode with WhatsApp recipients.',
      status: 'error',
    });
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('blocks single-answer composer submission while WhatsApp recipients are selected', async () => {
    mockAnswerMode.active = true;
    mockAnswerMode.composerAnswers = true;
    mockSubmitAnswerText.mockReturnValue(true);
    renderComposer({ includeWhatsAppReference: true });

    const textarea = await screen.findByTestId('text-input');
    await userEvent.type(textarea, 'Please send this reply{Enter}');

    expect(mockShowToast).toHaveBeenCalledWith({
      message: 'Cannot use Answer Mode with WhatsApp recipients.',
      status: 'error',
    });
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    expect(mockSubmitAnswerText).not.toHaveBeenCalled();
    expect(mockHandleComposerKeyDown).not.toHaveBeenCalled();
    expect(mockAsk).not.toHaveBeenCalled();
    expect(textarea).toHaveValue('Please send this reply');
    expect(sessionStorage.length).toBe(0);
  });

  test('keeps a staged attachment when a conflicting Answer Mode submit is blocked', async () => {
    mockAnswerMode.active = true;
    mockAnswerMode.composerAnswers = true;
    const { container } = renderComposer({ includeWhatsAppReference: true });

    await userEvent.type(await screen.findByTestId('text-input'), 'Reply to the selected chat');
    await attach(container, image());
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());
    expect(await screen.findByLabelText('Remove file')).toBeInTheDocument();

    const form = container.querySelector('form');
    if (!form) throw new Error('Composer form missing');
    fireEvent.submit(form);

    expect(mockAsk).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'Cannot use Answer Mode with WhatsApp recipients.',
        status: 'error',
      }),
    );
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Remove file')).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
  }, 20000);

  test('deduplicates conflict toasts across rapid keyboard and voice attempts', async () => {
    mockAnswerMode.active = true;
    mockAnswerMode.composerAnswers = true;
    renderComposer({ includeWhatsAppReference: true });

    const textarea = await screen.findByTestId('text-input');
    await userEvent.type(textarea, 'Please send this reply{Enter}');
    expect(mockShowToast).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId('voice-submit'));

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockAsk).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('keeps batch-answer mode WhatsApp sends bound to their selected recipients', async () => {
    mockAnswerMode.active = true;
    mockAnswerMode.batchMode = true;
    renderComposer({ includeWhatsAppReference: true });

    const textarea = await screen.findByTestId('text-input');
    await userEvent.type(textarea, 'Prepare a reply for the selected chat');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sendButton()).toBeEnabled();
    await userEvent.click(sendButton());

    expect(mockAsk).toHaveBeenCalledTimes(1);
    const [message] = mockAsk.mock.calls[0];
    expect(message.overrideUserMessageId).toEqual(expect.any(String));
    const selectionKey = `leaf-submitted-selection-v1:${JSON.stringify([
      'composer-test-user',
      message.overrideUserMessageId,
    ])}`;
    expect(JSON.parse(sessionStorage.getItem(selectionKey) ?? 'null')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'whatsapp_chat',
          chatId: selectedWhatsAppReference.chatId,
        }),
      ]),
    );
  });

  test('re-enables send once an attachment finishes uploading', async () => {
    const { container } = renderComposer();

    const textarea = await screen.findByTestId('text-input');
    await userEvent.type(textarea, 'hi');
    expect(sendButton()).toBeEnabled();

    await attach(container, image());
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());

    await waitFor(() => expect(sendButton()).toBeEnabled());
    expect(textarea).toHaveValue('hi');
  }, 20000);

  test('enables send for an attachment with no composer text', async () => {
    const { container } = renderComposer();
    await screen.findByTestId('text-input');
    expect(sendButton()).toBeDisabled();

    await attach(container, image());
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());

    await waitFor(() => expect(sendButton()).toBeEnabled());
  }, 20000);

  /**
   * The upload only starts once the browser has decoded the image. A decode it
   * refuses used to leave the attachment below `progress: 1`, which reads as
   * "still uploading" and disabled the send button for the rest of the session.
   */
  test('drops an image the browser cannot decode instead of disabling send', async () => {
    decodes = false;
    const { container } = renderComposer();

    const textarea = await screen.findByTestId('text-input');
    await userEvent.type(textarea, 'hi');

    await attach(container, image());
    await waitFor(() => expect(screen.queryByLabelText('Remove file')).not.toBeInTheDocument());

    expect(mockUpload).not.toHaveBeenCalled();
    expect(sendButton()).toBeEnabled();
    expect(textarea).toHaveValue('hi');
  }, 20000);

  /**
   * The composer is the app's busiest surface: every keystroke already re-renders
   * it for the row count and the send button's enabled state, so anything that
   * multiplies that work per character is a regression worth failing on. The
   * measured cost is ~2.5 commits per character (react-scan reports one ChatForm
   * render per keystroke in a real browser); the bound leaves headroom for jsdom
   * scheduling without tolerating a doubling.
   */
  test('keeps typing render-bounded', async () => {
    renderComposer();
    const textarea = await screen.findByTestId('text-input');
    await waitFor(() => expect(sendButton()).toBeInTheDocument());

    commits = 0;
    await userEvent.type(textarea, 'hello there');

    expect(commits).toBeLessThanOrEqual('hello there'.length * 3);
  }, 20000);
});
