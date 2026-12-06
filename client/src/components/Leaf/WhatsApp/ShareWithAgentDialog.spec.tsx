import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { EToolResources } from 'librechat-data-provider';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { TFileUpload } from 'librechat-data-provider';
import { whatsappAgentShareAtom } from '~/data-provider/Leaf/whatsappAgentShare';
import { useUploadFileMutation } from '~/data-provider/Files/mutations';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import ShareWithAgentDialog from './ShareWithAgentDialog';
import translation from '~/locales/en/translation.json';

const mockShowToast = jest.fn();
const mockRetrieve = jest.fn();
const mockUpload = jest.fn();
const mockOpenSpecialAgent = jest.fn();
const message = {
  id: 'source-message',
  chatId: 'source-chat@s.whatsapp.net',
  senderId: 'sender@s.whatsapp.net',
  timestamp: '2026-11-22T10:00:00Z',
  fromMe: false,
  media: { type: 'document', filename: 'proposal.pdf' },
};
const uploadedFile = {
  file_id: 'uploaded-file-id',
  temp_file_id: 'uploaded-temp-id',
  user: 'share-owner',
  bytes: 8,
  embedded: false,
  filename: 'proposal.pdf',
  filepath: '/uploads/proposal.pdf',
  object: 'file' as const,
  type: 'application/pdf',
  usage: 0,
  size: 8,
} as TFileUpload;
const i18n = i18next.createInstance();
const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  ...jest.requireActual('~/data-provider/Leaf/hooks'),
  useLeafContext: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/whatsappMedia', () => ({
  ...jest.requireActual('~/data-provider/Leaf/whatsappMedia'),
  useWhatsAppMedia: jest.fn(),
}));
jest.mock('~/data-provider/Agents/queries', () => ({
  ...jest.requireActual('~/data-provider/Agents/queries'),
  useListAgentsQuery: jest.fn(),
}));
jest.mock('~/data-provider/Files/mutations', () => ({
  ...jest.requireActual('~/data-provider/Files/mutations'),
  useUploadFileMutation: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const useLeafContextMock = jest.mocked(useLeafContext);
const useWhatsAppMediaMock = jest.mocked(useWhatsAppMedia);
const useListAgentsQueryMock = jest.mocked(useListAgentsQuery);
const useUploadFileMutationMock = jest.mocked(useUploadFileMutation);
const useSpecialAgentMock = jest.mocked(useSpecialAgent);

function setup() {
  const store = createStore();
  const close = jest.fn();
  const readBlob = new Blob(['pdf data'], { type: 'application/pdf' });
  useLeafContextMock.mockReturnValue({
    data: { masterAgentId: 'master-agent' },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useLeafContext>);
  useWhatsAppMediaMock.mockReturnValue({
    data: undefined,
    active: true,
    isCurrent: () => true,
    download: { retrieve: mockRetrieve, isLoading: false, error: undefined },
  } as unknown as ReturnType<typeof useWhatsAppMedia>);
  useListAgentsQueryMock.mockReturnValue({
    data: {
      data: [
        { id: 'special-agent-a', name: 'Finance Agent' },
        { id: 'special-agent-b', name: 'Operations Agent' },
      ],
    },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useListAgentsQuery>);
  useUploadFileMutationMock.mockReturnValue({
    mutateAsync: mockUpload,
  } as unknown as ReturnType<typeof useUploadFileMutation>);
  useSpecialAgentMock.mockReturnValue(mockOpenSpecialAgent);
  mockRetrieve.mockResolvedValue(readBlob);
  mockUpload.mockResolvedValue(uploadedFile);
  mockOpenSpecialAgent.mockResolvedValue(true);

  render(
    <I18nextProvider i18n={i18n}>
      <JotaiProvider store={store}>
        <ShareWithAgentDialog
          userId="share-owner"
          accountId="personal-account"
          chatId={message.chatId}
          message={message}
          close={close}
        />
      </JotaiProvider>
    </I18nextProvider>,
  );
  return { store, close, readBlob };
}

beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  mockShowToast.mockReset();
  mockRetrieve.mockReset();
  mockUpload.mockReset();
  mockOpenSpecialAgent.mockReset();
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

afterAll(() => {
  if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
  else Reflect.deleteProperty(globalThis, 'crypto');
});

test('reads and uploads once, then queues one attachment for each selected existing Agent chat', async () => {
  const { store, close } = setup();
  const user = userEvent.setup();

  await user.click(screen.getByRole('checkbox', { name: 'Finance Agent' }));
  await user.click(screen.getByRole('checkbox', { name: 'Operations Agent' }));
  await user.click(screen.getByRole('button', { name: 'Share attachment' }));

  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('special-agent-a'));
  expect(mockRetrieve).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  const uploadForm = mockUpload.mock.calls[0][0] as FormData;
  expect(uploadForm.get('message_file')).toBe('true');
  expect(uploadForm.get('agent_id')).toBeNull();
  const queue = store.get(whatsappAgentShareAtom);
  expect(queue?.targets.map(({ agentId }) => agentId)).toEqual([
    'special-agent-a',
    'special-agent-b',
  ]);
  expect(
    queue?.targets.every(({ file }) => file != null && file.file_id === uploadedFile.file_id),
  ).toBe(true);
  expect(queue?.sourceMediaUrl).toContain(
    '/accounts/personal-account/chats/source-chat%40s.whatsapp.net/messages/source-message/media',
  );
  expect(queue?.phase).toBe('opening');
  expect(close).toHaveBeenCalledTimes(1);
  expect(mockShowToast).toHaveBeenCalledTimes(1);
});

test('ignores a duplicate submit while the first attachment read is pending', async () => {
  const { store, readBlob } = setup();
  let resolveRead!: (blob: Blob) => void;
  mockRetrieve.mockImplementation(() => new Promise<Blob>((resolve) => (resolveRead = resolve)));
  const user = userEvent.setup();

  await user.click(screen.getByRole('checkbox', { name: 'Finance Agent' }));
  const submit = screen.getByRole('button', { name: 'Share attachment' });
  act(() => {
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  await waitFor(() => expect(mockRetrieve).toHaveBeenCalledTimes(1));
  await act(async () => {
    resolveRead(readBlob);
  });
  await waitFor(() => expect(store.get(whatsappAgentShareAtom)).not.toBeNull());
  expect(mockRetrieve).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

test('saves a separate copy to the selected Agent context library before queueing it', async () => {
  const { store } = setup();
  const user = userEvent.setup();

  await user.click(screen.getByRole('checkbox', { name: 'Finance Agent' }));
  await user.click(
    screen.getByRole('checkbox', {
      name: 'Also save a copy to each selected Agent’s file library',
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Share attachment' }));

  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('special-agent-a'));
  expect(mockRetrieve).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
  const uploadForm = mockUpload.mock.calls[0][0] as FormData;
  expect(uploadForm.get('agent_id')).toBe('special-agent-a');
  expect(uploadForm.get('tool_resource')).toBe(EToolResources.context);
  expect(uploadForm.get('message_file')).toBeNull();
  const queuedFile = store.get(whatsappAgentShareAtom)?.targets[0]?.file;
  expect(queuedFile).toBeDefined();
  if (!queuedFile) throw new Error('Expected the shared attachment in the Agent queue');
  expect(queuedFile.file_id).toBe(uploadedFile.file_id);
});

test('does not queue or open an Agent when the upload fails', async () => {
  const { store } = setup();
  mockUpload.mockRejectedValue(new Error('UPLOAD_FAILED'));
  const user = userEvent.setup();

  await user.click(screen.getByRole('checkbox', { name: 'Finance Agent' }));
  await user.click(screen.getByRole('button', { name: 'Share attachment' }));

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'No Agent chat received the attachment.',
  );
  expect(store.get(whatsappAgentShareAtom)).toBeNull();
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
  expect(mockRetrieve).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});
