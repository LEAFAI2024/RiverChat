import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  getPrivateEmailSourceDetail,
  issuePrivateEmailSearchReference,
} from 'librechat-data-provider';
import { whatsappAgentShareAtom } from '~/data-provider/Leaf/whatsappAgentShare';
import { useUploadFileMutation } from '~/data-provider/Files/mutations';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import ShareWithAgentDialog from './ShareWithAgentDialog';
import translation from '~/locales/en/translation.json';

const mockUpload = jest.fn();
const mockOpenAgent = jest.fn();
const mockIssueReference = jest.mocked(issuePrivateEmailSearchReference);
const mockGetDetail = jest.mocked(getPrivateEmailSourceDetail);
const i18n = i18next.createInstance();
const sourceSelection = {
  folder: 'INBOX',
  uidValidity: '13',
  uids: ['101', '102'],
};

jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const passthrough = ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', null, children);
  return {
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', props, children),
    Dialog: passthrough,
    DialogContent: passthrough,
    DialogDescription: passthrough,
    DialogHeader: passthrough,
    DialogTitle: ({ children }: { children: React.ReactNode }) =>
      React.createElement('h2', null, children),
  };
});
jest.mock('~/data-provider/Leaf/hooks', () => ({ useLeafContext: jest.fn() }));
jest.mock('~/data-provider/Agents/queries', () => ({
  useListAgentsQuery: jest.fn(),
}));
jest.mock('~/data-provider/Files/mutations', () => ({
  useUploadFileMutation: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/requestRoom', () => ({
  getLeafRequestRoom: () => ({ type: 'single', groupIds: ['group-a'] }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'user-a' } }),
}));
jest.mock('~/hooks/useLocalize', () => {
  const localize = (key: string, options?: { count?: number }) => {
    if (key === 'com_ui_email_share_selected_count') {
      return `${options?.count ?? 0} email(s) selected`;
    }
    if (key === 'com_ui_email_share_submit') return 'Share email';
    if (key === 'com_ui_cancel') return 'Cancel';
    return key;
  };
  return { __esModule: true, default: () => localize };
});
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: jest.fn(() => ({})),
  isLeafSessionCurrent: jest.fn(() => true),
  subscribeLeafSession: jest.fn(() => () => {}),
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  issuePrivateEmailSearchReference: jest.fn(),
  getPrivateEmailSourceDetail: jest.fn(),
}));

const useLeafContextMock = jest.mocked(useLeafContext);
const useListAgentsQueryMock = jest.mocked(useListAgentsQuery);
const useUploadFileMutationMock = jest.mocked(useUploadFileMutation);
const useSpecialAgentMock = jest.mocked(useSpecialAgent);

function setup() {
  const store = createStore();
  const queryClient = new QueryClient();
  const close = jest.fn();
  useLeafContextMock.mockReturnValue({
    data: { masterAgentId: 'master-agent' },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useLeafContext>);
  useListAgentsQueryMock.mockReturnValue({
    data: {
      data: [
        { id: 'agent-a', name: 'Finance Agent' },
        { id: 'agent-b', name: 'Operations Agent' },
      ],
    },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useListAgentsQuery>);
  useUploadFileMutationMock.mockReturnValue({
    mutateAsync: mockUpload,
  } as unknown as ReturnType<typeof useUploadFileMutation>);
  useSpecialAgentMock.mockReturnValue(mockOpenAgent);
  mockIssueReference.mockImplementation(
    async (_mailboxId, input) =>
      ({
        handle: `handle-${input.uid}`,
        sourceId: `source-${input.uid}`,
        sourceRevision: `revision-${input.uid}`,
      }) as Awaited<ReturnType<typeof issuePrivateEmailSearchReference>>,
  );
  mockGetDetail.mockImplementation(async ({ handle }) => {
    const uid = handle.replace('handle-', '');
    return {
      source: { sourceId: `source-${uid}`, sourceRevision: `revision-${uid}` },
      data: {
        message: {
          uid,
          subject: `Subject ${uid}`,
          from: 'sender@example.com',
          to: 'recipient@example.com',
          cc: '',
          size: null,
          flags: [],
          date: '2026-11-23',
        },
        body: `Summary snippet for ${uid}. ${'Private full body detail. '.repeat(30)}Confidential ending sentinel`,
        bodyTruncated: false,
        bodyUnavailable: false,
        attachments: [],
        attachmentsTruncated: false,
      },
    };
  });

  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <JotaiProvider store={store}>
          <ShareWithAgentDialog
            accountId="account-1"
            mailboxId="0123456789abcdef01234567"
            mailboxRevision={1}
            source={sourceSelection}
            close={close}
          />
        </JotaiProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { store, close };
}

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  mockUpload.mockReset();
  mockOpenAgent.mockReset().mockResolvedValue(true);
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: jest.fn(() => 'test-share-id'),
  });
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

test('allows multiple selected emails but only one Agent, then queues one compact share', async () => {
  const { store, close } = setup();
  const user = userEvent.setup();

  await screen.findByText('Subject 101');
  expect(screen.getByText('Subject 102')).toBeInTheDocument();
  expect(screen.getByText('2 email(s) selected')).toBeInTheDocument();
  const radios = screen.getAllByRole('radio');
  expect(radios).toHaveLength(3);

  await user.click(screen.getByRole('radio', { name: 'Finance Agent' }));
  await user.click(screen.getByRole('radio', { name: 'Operations Agent' }));
  expect(screen.getByRole('radio', { name: 'Finance Agent' })).not.toBeChecked();
  expect(screen.getByRole('radio', { name: 'Operations Agent' })).toBeChecked();

  mockUpload.mockResolvedValue({
    file_id: 'shared-file',
    filename: 'shared-email.txt',
  });
  await user.click(screen.getByRole('button', { name: 'Share email' }));

  await waitFor(() => expect(mockOpenAgent).toHaveBeenCalledWith('agent-b'));
  const queued = store.get(whatsappAgentShareAtom);
  expect(queued?.targets).toHaveLength(1);
  expect(queued?.targets[0]?.agentId).toBe('agent-b');
  expect(queued?.targets[0]?.prompt).toContain('Subject 101');
  expect(queued?.targets[0]?.prompt).toContain('Subject 102');
  expect(queued?.targets[0]?.prompt).toContain('Summary snippet for 101');
  expect(queued?.targets[0]?.prompt).toContain(
    'Original email: http://localhost:3080/email#source=',
  );
  expect(queued?.targets[0]?.prompt).not.toContain('Confidential ending sentinel');
  expect(close).toHaveBeenCalledTimes(1);
});
