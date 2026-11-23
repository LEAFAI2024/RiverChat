import { webcrypto } from 'node:crypto';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { render, screen, waitFor } from '@testing-library/react';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import { whatsappAgentShareAtom } from '~/data-provider/Leaf/whatsappAgentShare';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useAuthContext, useLocalize } from '~/hooks';
import type { FileSelection } from './Preview';
import ShareWithAgentDialog from './ShareWithAgentDialog';

const mockOpenSpecialAgent = jest.fn();
const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  const passthrough = ({ children }: { children: ReactNode }) =>
    React.createElement(React.Fragment, null, children);
  return {
    Button: ({ children, disabled, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', { disabled, onClick }, children),
    Dialog: passthrough,
    DialogContent: ({ children, className }: { children: ReactNode; className?: string }) =>
      React.createElement('div', { className, 'data-testid': 'share-dialog-content' }, children),
    DialogDescription: passthrough,
    DialogHeader: passthrough,
    DialogTitle: ({ children }: { children: ReactNode }) =>
      React.createElement('h2', null, children),
  };
});
jest.mock('~/data-provider/Agents/queries', () => ({ useListAgentsQuery: jest.fn() }));
jest.mock('~/data-provider/Leaf/hooks', () => ({ useLeafContext: jest.fn() }));
jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: jest.fn(),
  useLocalize: () => (key: string) => key,
}));

const useListAgentsQueryMock = jest.mocked(useListAgentsQuery);
const useLeafContextMock = jest.mocked(useLeafContext);
const useSpecialAgentMock = jest.mocked(useSpecialAgent);
const useAuthContextMock = jest.mocked(useAuthContext);

const files: FileSelection[] = [
  {
    userId: 'user-1',
    projectId: '764',
    resourceId: 'hillcrest:1',
    path: 'Contracts/Lease.docx',
    name: 'Lease.docx',
  },
  {
    userId: 'user-1',
    projectId: '764',
    resourceId: 'hillcrest:1',
    path: 'Minutes/Board meeting.pdf',
    name: 'Board meeting.pdf',
  },
];

function setup() {
  const store = createStore();
  const close = jest.fn();
  useAuthContextMock.mockReturnValue({ user: { id: 'user-1' } } as never);
  useLeafContextMock.mockReturnValue({
    data: { masterAgentId: 'master-agent' },
    isLoading: false,
    isError: false,
  } as never);
  useListAgentsQueryMock.mockReturnValue({
    data: { data: [{ id: 'special-agent', name: 'Project Agent' }] },
    isLoading: false,
    isError: false,
  } as never);
  useSpecialAgentMock.mockReturnValue(mockOpenSpecialAgent);
  mockOpenSpecialAgent.mockResolvedValue(true);

  render(
    <JotaiProvider store={store}>
      <ShareWithAgentDialog files={files} projectName="Hillcrest" close={close} />
    </JotaiProvider>,
  );

  return { store, close };
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
});

afterEach(() => {
  jest.clearAllMocks();
});

afterAll(() => {
  if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
  else Reflect.deleteProperty(globalThis, 'crypto');
});

it('queues selected FileX paths as project-scoped references for an Agent', async () => {
  const { store, close } = setup();
  const user = userEvent.setup();

  await user.click(screen.getByRole('checkbox', { name: 'Project Agent' }));
  await user.click(screen.getByRole('button', { name: 'com_ui_filex_share_with_ai_action' }));

  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('special-agent'));
  const queued = store.get(whatsappAgentShareAtom);
  expect(queued).toMatchObject({
    accountId: 'user-1',
    chatId: 'filex',
    phase: 'opening',
    targets: [{ agentId: 'special-agent', name: 'Project Agent' }],
  });
  expect(queued?.targets[0]?.message).toContain('Project: Hillcrest (project ID 764).');
  expect(queued?.targets[0]?.message).toContain('- Contracts/Lease.docx (name: Lease.docx)');
  expect(queued?.targets[0]?.message).toContain(
    '- Minutes/Board meeting.pdf (name: Board meeting.pdf)',
  );
  expect(queued?.targets[0]).not.toHaveProperty('file');
  expect(close).toHaveBeenCalledTimes(1);
});

it('keeps the share dialog and long file names within the viewport', () => {
  setup();

  expect(screen.getByTestId('share-dialog-content')).toHaveClass(
    'w-[calc(100vw-2rem)]',
    'min-w-0',
    'max-w-lg',
    'overflow-x-hidden',
  );
  expect(screen.getByRole('list').firstElementChild).toHaveClass('max-w-full', 'truncate');
});
