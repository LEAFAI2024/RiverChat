import i18n from 'i18next';
import { request } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { formatDisplayDateTime } from '~/utils/date';
import ApprovalHistory from './ApprovalHistory';

jest.mock('~/components/Leaf/FeatureAccess', () => ({ useFeatureAccess: jest.fn() }));
jest.mock('~/data-provider/Leaf/whatsappConnection', () => ({
  whatsappBase: () => '/api/auth/leaf/whatsapp',
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('./ReplySheet', () => ({
  __esModule: true,
  default: ({
    conversationId,
    messageId,
    draft,
    recoveredFromStorage,
  }: {
    conversationId: string;
    messageId: string;
    draft: string;
    recoveredFromStorage: boolean;
  }) => (
    <div data-testid="recovered-reply" data-conversation={conversationId}>
      {`${messageId}:${draft}:${recoveredFromStorage}`}
    </div>
  ),
}));

const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';
const approvalId = '2f22be45-7f50-42fb-95de-4ab21b6398d1';
const item = {
  accountId,
  approvalId,
  conversationId: 'convo-1',
  assistantMessageId: 'answer-1',
  recipients: ['60123456789@s.whatsapp.net'],
  createdAt: '2026-10-14T08:00:00.000Z',
};

function mount(userId = 'owner-1', scope?: { conversationId?: string }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApprovalHistory userId={userId} conversationId={scope ? scope.conversationId : 'convo-1'} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  (useFeatureAccess as jest.Mock).mockReturnValue(true);
  jest.spyOn(request, 'get').mockReset();
});
afterEach(() => jest.restoreAllMocks());

test('WhatsApp page history lists the owner’s approvals across conversations', async () => {
  (request.get as jest.Mock).mockResolvedValue({
    items: [{ ...item, conversationId: 'other-conversation' }],
    nextCursor: null,
  });
  mount('owner-1', {});
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  expect(screen.getByText('com_ui_leaf_approved_replies_all_description')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_leaf_approved_replies_description')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByText('com_ui_leaf_review_approved_reply')).toBeInTheDocument(),
  );
  expect(request.get).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/approved-replies',
    expect.objectContaining({ signal: expect.anything() }),
  );
  fireEvent.click(screen.getByText('com_ui_leaf_review_approved_reply'));
  expect(screen.getByTestId('recovered-reply')).toHaveAttribute(
    'data-conversation',
    'other-conversation',
  );
});

test('opens a durable approval from server history without staging a new send', async () => {
  (request.get as jest.Mock).mockResolvedValue({ items: [item], nextCursor: null });
  mount();
  expect(request.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  expect(screen.getByText('com_ui_leaf_approved_replies_description')).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByText('com_ui_leaf_review_approved_reply')).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByText('com_ui_leaf_review_approved_reply'));
  expect(screen.getByTestId('recovered-reply')).toHaveTextContent('answer-1::true');
  expect(request.get).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/approved-replies?conversationId=convo-1',
    expect.objectContaining({ signal: expect.anything() }),
  );
});

test('global and conversation history show the matching empty copy', async () => {
  (request.get as jest.Mock).mockResolvedValue({ items: [], nextCursor: null });
  const global = mount('owner-1', {});
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  await waitFor(() =>
    expect(screen.getByText('com_ui_leaf_approved_replies_all_empty')).toBeInTheDocument(),
  );
  global.unmount();

  mount();
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  await waitFor(() =>
    expect(screen.getByText('com_ui_leaf_approved_replies_empty')).toBeInTheDocument(),
  );
});

test('formats approval timestamps using the application locale', async () => {
  await i18n.init({ lng: 'fr', fallbackLng: false, resources: { fr: { translation: {} } } });
  (request.get as jest.Mock).mockResolvedValue({ items: [item], nextCursor: null });
  mount();
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  const formattedDate = formatDisplayDateTime(new Date(item.createdAt));
  await waitFor(() => expect(screen.getByText(formattedDate)).toBeInTheDocument());
});

test('does not expose history when WhatsApp read access is denied', () => {
  (useFeatureAccess as jest.Mock).mockReturnValue(false);
  mount();
  expect(screen.queryByText('com_ui_leaf_approved_replies')).not.toBeInTheDocument();
  expect(request.get).not.toHaveBeenCalled();
});

test('rejects a cross-conversation server result', async () => {
  (request.get as jest.Mock).mockResolvedValue({
    items: [{ ...item, conversationId: 'other-conversation' }],
    nextCursor: null,
  });
  mount();
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  expect(screen.queryByText('com_ui_leaf_review_approved_reply')).not.toBeInTheDocument();
});

test('loads older approvals only when requested', async () => {
  (request.get as jest.Mock)
    .mockResolvedValueOnce({ items: [item], nextCursor: 'older-cursor' })
    .mockResolvedValueOnce({
      items: [
        {
          ...item,
          approvalId: 'fd9e747e-41d8-4c6e-ae3a-f21c1014f314',
          assistantMessageId: 'answer-older',
        },
      ],
      nextCursor: null,
    });
  mount();
  fireEvent.click(screen.getByText('com_ui_leaf_approved_replies'));
  await waitFor(() =>
    expect(screen.getByText('com_ui_leaf_load_older_replies')).toBeInTheDocument(),
  );
  expect(request.get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('com_ui_leaf_load_older_replies'));
  await waitFor(() =>
    expect(screen.getAllByText('com_ui_leaf_review_approved_reply')).toHaveLength(2),
  );
  expect(request.get).toHaveBeenLastCalledWith(
    '/api/auth/leaf/whatsapp/approved-replies?conversationId=convo-1&cursor=older-cursor',
    expect.objectContaining({ signal: expect.anything() }),
  );
});
