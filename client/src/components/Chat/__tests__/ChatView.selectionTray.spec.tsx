import '@testing-library/jest-dom';
import { dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { WhatsAppChatReference, WorkReference } from '../Selection/work';
import { fireEvent, render, screen, waitFor } from 'test/layout-test-utils';
import ChatView from '../ChatView';

const mockRoute = { conversationId: 'new' };
let mockUser: { id: string } | null = null;
const mockDismissReplyDraft = jest.fn();
const mockCaptureSubmittedSelection = jest.fn();
const mockDiscardSubmittedSelection = jest.fn();
const mockSubmitMessage = jest.fn();
let mockSelection: {
  references: Array<WhatsAppChatReference | WorkReference>;
  captureSubmittedSelection: typeof mockCaptureSubmittedSelection;
  discardSubmittedSelection: typeof mockDiscardSubmittedSelection;
  replyDraft: {
    messageId: string;
    text: string;
    references: Array<WhatsAppChatReference | WorkReference>;
    recoveredFromStorage: boolean;
  } | null;
  dismissReplyDraft: typeof mockDismissReplyDraft;
} | null = null;

const mockChatContext = {
  conversation: { conversationId: 'new', endpoint: 'openAI', messages: [] },
  files: new Map(),
  setFiles: jest.fn(),
  isSubmitting: false,
  setIsSubmitting: jest.fn(),
  filesLoading: false,
  setFilesLoading: jest.fn(),
  newConversation: jest.fn(),
  handleStopGenerating: jest.fn(),
  stopGenerating: jest.fn(),
  getMessages: jest.fn(),
  ask: jest.fn(),
};

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useParams: () => mockRoute,
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual('~/hooks/AuthContext').AuthContext,
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuthContext: () => ({ user: mockUser }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useCodeWorkspace: () => ({ visible: false, canSubmit: true, state: 'ready' }),
  useFileHandlingNoChatContext: () => ({ abortUpload: jest.fn() }),
  useScrollbarGutterSeed: jest.fn(),
  useChatHelpers: () => mockChatContext,
  useAddedResponse: () => ({}),
  useAdaptiveSSE: jest.fn(),
  useResumeOnLoad: jest.fn(),
  useQueueDrain: jest.fn(),
  useQueuedTurnReveal: () => jest.fn(),
  useTextarea: () => ({
    isNotAppendable: false,
    handlePaste: jest.fn(),
    handleKeyDown: jest.fn(),
    handleCompositionStart: jest.fn(),
    handleCompositionEnd: jest.fn(),
  }),
  useAutoSave: () => ({}),
  useRequiresKey: () => ({ requiresKey: false }),
  useHandleKeyUp: () => jest.fn(),
  useQueryParams: () => ({
    isPreparing: false,
    settingsError: null,
    clearSettingsError: jest.fn(),
  }),
  useSubmitMessage: () => ({ submitMessage: mockSubmitMessage, submitPrompt: jest.fn() }),
  useFocusChatEffect: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
  useGetFileConfig: () => ({ data: undefined, isLoading: false, isSuccess: true }),
  useGetFiles: () => ({ data: [] }),
  useGetEndpointsQuery: () => ({ data: undefined }),
  useGetAgentByIdQuery: () => ({ data: undefined }),
  useUploadFileMutation: () => ({ mutate: jest.fn(), mutateAsync: jest.fn() }),
  useDeleteFilesMutation: () => ({ mutateAsync: jest.fn() }),
  useSpeechToTextMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useSubmitToolApprovalMutation: () => ({ mutateAsync: jest.fn() }),
  useSubmitAskAnswerMutation: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('~/data-provider/Leaf/composer-provider', () => ({
  LeafComposerScopeRecovery: () => null,
  useLeafComposerReady: () => true,
}));
jest.mock('~/hooks/Input/useAskAnswerMode', () => ({
  __esModule: true,
  default: () => ({
    active: false,
    batchMode: false,
    composerAnswers: false,
    composerLocked: false,
    draftId: null,
    otherLabel: null,
    submitText: jest.fn(),
    handleComposerKeyDown: jest.fn(),
  }),
}));
jest.mock('~/hooks/Chat/useSteering', () => ({
  __esModule: true,
  default: () => ({ enabled: false, duringRunActive: false, canControlGeneration: false }),
}));
jest.mock('~/voice/Provider', () => ({
  NaturalVoiceProvider: ({ children }: { children: React.ReactNode }) => children,
  useNaturalVoice: () => null,
}));
jest.mock('~/voice/Button', () => ({
  __esModule: true,
  default: () => null,
  NaturalVoiceWaveform: () => null,
}));
jest.mock('~/Providers/BadgeRowContext', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useBadgeRowContext: () => undefined,
}));
jest.mock('~/components/Leaf/GroupSwitch', () => ({ __esModule: true, default: () => null }));
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils/drafts'),
  getAllContentText: () => '',
  cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(' '),
  getModelSpec: () => undefined,
  hasIncompleteFiles: () => false,
  removeFocusRings: '',
}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
}));
jest.mock('../Selection/context', () => ({
  WorkSelectionProvider: ({ children }: { children: React.ReactNode }) => children,
  useWorkSelection: () => mockSelection,
}));
jest.mock('../Selection/Tray', () => ({
  __esModule: true,
  default: () => <div data-testid="work-selection-tray" />,
}));

jest.mock('../Presentation', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../Header', () => ({ __esModule: true, default: () => null }));
jest.mock('../Footer', () => ({
  __esModule: true,
  default: () => null,
  useConfiguredFooter: () => false,
  useLandingFooter: () => true,
}));
jest.mock('../Landing', () => ({ __esModule: true, default: () => null }));
jest.mock('../Messages/MessagesView', () => ({
  __esModule: true,
  default: () => <div data-testid="messages-view" />,
}));
jest.mock('../Input/ConversationStarters', () => ({ __esModule: true, default: () => null }));
jest.mock('../Selection/ReplySheet', () => ({
  __esModule: true,
  default: ({
    userId,
    conversationId,
    messageId,
    draft,
    recoveredFromStorage,
    chats,
    references,
  }: {
    userId: string;
    conversationId: string;
    messageId: string;
    draft: string;
    recoveredFromStorage?: boolean;
    chats: WhatsAppChatReference[];
    references: WorkReference[];
  }) => (
    <div
      data-testid="reply-sheet"
      data-user-id={userId}
      data-conversation-id={conversationId}
      data-message-id={messageId}
      data-draft={draft}
      data-recovered={String(recoveredFromStorage)}
      data-chat-ids={chats.map((chat) => chat.chatId).join(',')}
      data-work-reference-ids={references.map((reference) => reference.id).join(',')}
    />
  ),
}));
jest.mock('../Selection/ApprovalHistory', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/AskUserQuestionPopover', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/DuringRunSendButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../ProjectLandingChip', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/TextareaHeader', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/PromptsCommand', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/SkillsCommand', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/CollapseChat', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/QuoteButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/StreamAudio', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/TokenUsage', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/StopButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/SendButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/Mention', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/Composer/Bar', () => ({
  __esModule: true,
  default: ({ textSlot }: { textSlot: React.ReactNode }) => textSlot,
}));

beforeEach(() => {
  // Dictation reads the speech endpoint even when this fixture never starts recording.
  jest.spyOn(dataService, 'getCustomConfigSpeech').mockResolvedValue({});
  mockRoute.conversationId = 'new';
  mockChatContext.conversation.conversationId = 'new';
  mockUser = null;
  mockSelection = {
    references: [],
    captureSubmittedSelection: mockCaptureSubmittedSelection,
    discardSubmittedSelection: mockDiscardSubmittedSelection,
    replyDraft: null,
    dismissReplyDraft: mockDismissReplyDraft,
  };
  mockDismissReplyDraft.mockClear();
  mockCaptureSubmittedSelection.mockReset();
  mockDiscardSubmittedSelection.mockReset();
  mockSubmitMessage.mockReset();
});

test('renders the selection tray only inside the primary composer across split ChatViews', () => {
  const { container } = render(
    <>
      <ChatView index={0} messagesQuery={{ data: [], isLoading: false, isFetching: false }} />
      <ChatView index={1} messagesQuery={{ data: [], isLoading: false, isFetching: false }} />
    </>,
  );

  const composers = container.querySelectorAll('form');
  const trays = screen.getAllByTestId('work-selection-tray');

  expect(composers).toHaveLength(2);
  expect(trays).toHaveLength(1);
  expect(composers[0]).toContainElement(trays[0]);
  expect(composers[1]).not.toContainElement(trays[0]);
});

test('sends selected source references and binds WhatsApp selection to the submitted user message', async () => {
  mockUser = { id: 'user-9' };
  const submissionOrder: string[] = [];
  mockCaptureSubmittedSelection.mockImplementation(() => {
    submissionOrder.push('capture');
    return true;
  });
  mockSubmitMessage.mockImplementation(() => {
    submissionOrder.push('submit');
  });
  mockSelection = {
    ...mockSelection!,
    references: [
      {
        kind: 'whatsapp_chat',
        accountId: '00000000-0000-4000-8000-000000000007',
        chatId: '12025550123@s.whatsapp.net',
        label: 'Building manager',
      },
      {
        kind: 'task',
        groupId: '764',
        id: 42,
        sourceId: 'system:task:42',
        label: 'Repair the lobby light',
      },
    ],
  };
  render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Give me an update' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);

  await waitFor(() => expect(mockSubmitMessage).toHaveBeenCalledTimes(1));
  const submitted = mockSubmitMessage.mock.calls[0][0];
  expect(submitted.text).toContain('Give me an update\n\nSelected source references:');
  expect(submitted.text).toContain(
    'Personal WhatsApp account 00000000-0000-4000-8000-000000000007',
  );
  expect(submitted.text).toContain('Group 764, Task #42');
  expect(submitted.submittedUserMessageId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(mockCaptureSubmittedSelection).toHaveBeenCalledWith(submitted.submittedUserMessageId);
  expect(submissionOrder).toEqual(['capture', 'submit']);
});

test('keeps composer text and refuses to submit when selection persistence fails', async () => {
  mockUser = { id: 'user-9' };
  mockCaptureSubmittedSelection.mockReturnValue(false);
  mockSelection = {
    ...mockSelection!,
    references: [
      {
        kind: 'whatsapp_chat',
        accountId: '00000000-0000-4000-8000-000000000007',
        chatId: '12025550123@s.whatsapp.net',
        label: 'Building manager',
      },
    ],
  };
  render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Send only if the selection is saved' } });
  fireEvent.submit(textbox.closest('form') as HTMLFormElement);

  await waitFor(() => expect(mockCaptureSubmittedSelection).toHaveBeenCalledTimes(1));
  expect(mockSubmitMessage).not.toHaveBeenCalled();
  expect(textbox).toHaveValue('Send only if the selection is saved');
});

test('clears a persisted association on rejected send, keeps the draft, and permits retry', async () => {
  mockUser = { id: 'user-9' };
  const persistedAssociations = new Set<string>();
  mockCaptureSubmittedSelection.mockImplementation((messageId: string) => {
    persistedAssociations.add(messageId);
    return true;
  });
  mockDiscardSubmittedSelection.mockImplementation((messageId: string) => {
    persistedAssociations.delete(messageId);
  });
  mockSubmitMessage
    .mockImplementationOnce((data: { submittedUserMessageId?: string }) => {
      expect(data.submittedUserMessageId).toBeTruthy();
      expect(persistedAssociations.has(data.submittedUserMessageId!)).toBe(true);
      return false;
    })
    .mockImplementationOnce((data: { submittedUserMessageId?: string }) => {
      expect(data.submittedUserMessageId).toBeTruthy();
      expect(persistedAssociations.has(data.submittedUserMessageId!)).toBe(true);
    });
  mockSelection = {
    ...mockSelection!,
    references: [
      {
        kind: 'whatsapp_chat',
        accountId: '00000000-0000-4000-8000-000000000007',
        chatId: '12025550123@s.whatsapp.net',
        label: 'Building manager',
      },
    ],
  };
  render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Retry this message with its selected chat' } });
  fireEvent.submit(textbox.closest('form') as HTMLFormElement);

  await waitFor(() => expect(mockSubmitMessage).toHaveBeenCalledTimes(1));
  const firstAttempt = mockSubmitMessage.mock.calls[0][0];
  expect(mockCaptureSubmittedSelection).toHaveBeenNthCalledWith(
    1,
    firstAttempt.submittedUserMessageId,
  );
  expect(mockDiscardSubmittedSelection).toHaveBeenCalledWith(firstAttempt.submittedUserMessageId);
  expect(persistedAssociations.has(firstAttempt.submittedUserMessageId)).toBe(false);
  expect(textbox).toHaveValue('Retry this message with its selected chat');

  fireEvent.submit(textbox.closest('form') as HTMLFormElement);

  await waitFor(() => expect(mockSubmitMessage).toHaveBeenCalledTimes(2));
  const retry = mockSubmitMessage.mock.calls[1][0];
  expect(mockCaptureSubmittedSelection).toHaveBeenNthCalledWith(2, retry.submittedUserMessageId);
  expect(retry.submittedUserMessageId).not.toBe(firstAttempt.submittedUserMessageId);
  expect(persistedAssociations.has(retry.submittedUserMessageId)).toBe(true);
  expect(retry.text).toContain('Retry this message with its selected chat');
  expect(textbox).toHaveValue('Retry this message with its selected chat');
});

test('routes the persisted reply draft, WhatsApp recipients, and work references to ReplySheet', () => {
  mockRoute.conversationId = 'conversation-7';
  mockUser = { id: 'user-9' };
  mockSelection = {
    references: [],
    captureSubmittedSelection: mockCaptureSubmittedSelection,
    discardSubmittedSelection: mockDiscardSubmittedSelection,
    replyDraft: {
      messageId: 'assistant-message-12',
      text: 'Please share this update.',
      recoveredFromStorage: true,
      references: [
        {
          kind: 'whatsapp_chat',
          accountId: '00000000-0000-4000-8000-000000000007',
          chatId: '12025550123@s.whatsapp.net',
          label: 'Building manager',
        },
        {
          kind: 'task',
          groupId: '764',
          id: 42,
          sourceId: 'capture-42',
          label: 'Repair the lobby light',
        },
      ],
    },
    dismissReplyDraft: mockDismissReplyDraft,
  };

  render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

  expect(screen.getByTestId('reply-sheet')).toHaveAttribute('data-user-id', 'user-9');
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute(
    'data-conversation-id',
    'conversation-7',
  );
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute(
    'data-message-id',
    'assistant-message-12',
  );
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute(
    'data-draft',
    'Please share this update.',
  );
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute('data-recovered', 'true');
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute(
    'data-chat-ids',
    '12025550123@s.whatsapp.net',
  );
  expect(screen.getByTestId('reply-sheet')).toHaveAttribute('data-work-reference-ids', '42');
});

test('keeps the message pane and composer in shrink-safe responsive layout containers', () => {
  mockRoute.conversationId = 'conversation-7';
  mockChatContext.conversation.conversationId = 'conversation-7';

  const { container } = render(
    <ChatView
      messagesQuery={{
        data: [{ messageId: 'message-1' } as TMessage],
        isLoading: false,
        isFetching: false,
      }}
    />,
  );

  const layoutDivs = Array.from(container.querySelectorAll('div'));
  const chatRoot = layoutDivs.find(
    (element) =>
      element.classList.contains('h-full') && element.classList.contains('overflow-hidden'),
  );
  const chatPane = container.querySelector<HTMLDivElement>('[data-chat-pane="0"]');
  const contentRow = layoutDivs.find(
    (element) => element.classList.contains('lg:flex-row') && element.classList.contains('flex-1'),
  );
  const composer = container.querySelector('form');
  const composerFrame = container.querySelector<HTMLDivElement>('[data-chat-composer-band="0"]');

  if (!chatRoot || !chatPane || !contentRow || !composer || !composerFrame) {
    throw new Error('Expected the chat layout and composer elements to render.');
  }

  expect(chatRoot).toHaveClass('min-h-0', 'min-w-0', 'flex-col');
  expect(chatPane).toHaveClass('min-w-0', 'flex-col');
  expect(composerFrame).toHaveClass('min-w-0', 'shrink-0');
  expect(contentRow).toHaveClass('min-h-0', 'min-w-0', 'flex-col', 'lg:flex-row');
  expect(composerFrame).toContainElement(composer);
  expect(chatPane).toContainElement(composerFrame);
  expect(chatPane).toContainElement(screen.getByTestId('messages-view'));
});
