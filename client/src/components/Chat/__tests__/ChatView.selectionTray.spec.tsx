import '@testing-library/jest-dom';
import { render, screen } from 'test/layout-test-utils';
import type { TMessage } from 'librechat-data-provider';
import type { WhatsAppChatReference, WorkReference } from '../Selection/work';
import ChatView from '../ChatView';

const mockRoute = { conversationId: 'new' };
let mockUser: { id: string } | null = null;
const mockDismissReplyDraft = jest.fn();
let mockSelection: {
  replyDraft: {
    messageId: string;
    text: string;
    references: Array<WhatsAppChatReference | WorkReference>;
    recoveredFromStorage: boolean;
  } | null;
  dismissReplyDraft: typeof mockDismissReplyDraft;
} | null = null;

const mockChatContext = {
  conversation: { conversationId: 'new', messages: [] },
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
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuthContext: () => ({ user: mockUser }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useChatHelpers: () => mockChatContext,
  useAddedResponse: () => ({}),
  useAdaptiveSSE: jest.fn(),
  useResumeOnLoad: jest.fn(),
  useQueueDrain: jest.fn(),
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
  useQueryParams: jest.fn(),
  useSubmitMessage: () => ({ submitMessage: jest.fn(), submitPrompt: jest.fn() }),
  useFocusChatEffect: jest.fn(),
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: undefined }) }));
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
jest.mock('~/components/Leaf', () => ({ GroupSwitch: () => null, WorkPanel: () => null }));
jest.mock('~/utils', () => ({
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
jest.mock('../Footer', () => ({ __esModule: true, default: () => null }));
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
jest.mock('../Input/InterruptSteerButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/DuringRunSendButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../ProjectLandingChip', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/PendingSteerChips', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/PendingQuoteChips', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/Files/AttachFileChat', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/Files/FileFormChat', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/InFlightSteers', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/TextareaHeader', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/PromptsCommand', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/SkillsCommand', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/AudioRecorder', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/CollapseChat', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/QuoteButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/StreamAudio', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/TokenUsage', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/StopButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/SendButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/EditBadges', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/BadgeRow', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/Mention', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/PendingManualSkillsChips', () => ({ __esModule: true, default: () => null }));

beforeEach(() => {
  mockRoute.conversationId = 'new';
  mockUser = null;
  mockSelection = null;
  mockDismissReplyDraft.mockClear();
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

test('routes the persisted reply draft, WhatsApp recipients, and work references to ReplySheet', () => {
  mockRoute.conversationId = 'conversation-7';
  mockUser = { id: 'user-9' };
  mockSelection = {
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
  const chatPane = layoutDivs.find(
    (element) =>
      element.classList.contains('flex-1') &&
      element.classList.contains('min-h-0') &&
      element.classList.contains('overflow-hidden'),
  );
  const contentRow = layoutDivs.find(
    (element) => element.classList.contains('lg:flex-row') && element.classList.contains('flex-1'),
  );
  const composer = container.querySelector('form');
  const composerFrame = layoutDivs.find(
    (element) =>
      element.classList.contains('shrink-0') &&
      element.classList.contains('w-full') &&
      element.classList.contains('min-w-0'),
  );

  if (!chatRoot || !chatPane || !contentRow || !composer || !composerFrame) {
    throw new Error('Expected the chat layout and composer elements to render.');
  }

  expect(chatRoot).toHaveClass('min-h-0', 'min-w-0', 'flex-col');
  expect(chatPane).toHaveClass('min-w-0', 'flex-col');
  expect(contentRow).toHaveClass('min-h-0', 'min-w-0', 'flex-col', 'lg:flex-row');
  expect(composerFrame).toContainElement(composer);
  expect(chatPane).toContainElement(composerFrame);
  expect(chatPane).toContainElement(screen.getByTestId('messages-view'));
});
