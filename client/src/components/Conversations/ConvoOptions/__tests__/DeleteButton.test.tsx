import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { supersedeNavigation } from '~/hooks/Conversations/useNavigateToConvo';
let mockNavigationEpoch = 0;
jest.mock('~/hooks/Conversations/useNavigateToConvo', () => ({
  captureConversationNavigationEpoch: () => mockNavigationEpoch,
  supersedeNavigation: () => { mockNavigationEpoch++; },
}));
const beginConversationIntent = (_index: number) => { supersedeNavigation(); return Symbol(); };
const endConversationIntent = (_index: number, _token: symbol) => {};
import { DeleteConversationDialog } from '../DeleteButton';

const mockNavigate = jest.fn();
const mockNewConversation = jest.fn();
const mockRoute = { current: 'convo-1' as string | undefined };
const mockDeleteOptions: { current?: { onSuccess?: (data: unknown, vars: object) => void } } = {};
const mockDeleteVars: { current?: object } = {};
let mockUser = { id: 'owner', provider: 'local' };

jest.mock('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => ({ conversationId: mockRoute.current }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ getQueryData: jest.fn() }),
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  QueryKeys: { messages: 'messages' },
}));
jest.mock('@librechat/client', () => {
  const Box = ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  );
  return {
    Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
      <button onClick={onClick}>{children}</button>
    ),
    Spinner: () => <span role="status" />,
    OGDialog: Box,
    OGDialogClose: Box,
    OGDialogTitle: Box,
    OGDialogHeader: Box,
    OGDialogContent: Box,
    useToastContext: () => ({ showToast: jest.fn() }),
  };
});
jest.mock('~/data-provider', () => ({
  useDeleteConversationMutation: (options: {
    onSuccess?: (data: unknown, vars: object) => void;
  }) => {
    mockDeleteOptions.current = options;
    return {
      mutate: (vars: object) => {
        mockDeleteVars.current = vars;
      },
      isLoading: false,
    };
  },
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
}));
jest.mock('~/data-provider/Leaf/session', () => ({ captureAuthAttempt: () => 1, isAuthAttemptCurrent: () => true, captureLeafSession: () => ({accountId: 'owner', generation: 1}), isLeafSessionCurrent: () => true }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('~/common', () => ({ NotificationSeverity: { SUCCESS: 'success', ERROR: 'error' } }));

const renderDialog = (getCurrentConversationId?: () => string | undefined) =>
  render(
    <DeleteConversationDialog
      conversationId="convo-1"
      title="Hello"
      retainView={jest.fn()}
      setShowDeleteDialog={jest.fn()}
      getCurrentConversationId={getCurrentConversationId}
    />,
  );

describe('DeleteConversationDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRoute.current = 'convo-1';
    mockUser = { id: 'owner', provider: 'local' };
  });

  it('carries the id its menu item points aria-controls at', () => {
    const { container } = renderDialog();

    expect(container.querySelector('#delete-conversation-dialog')).not.toBeNull();
  });

  it('leaves a chat opened after the delete was confirmed', () => {
    renderDialog(() => 'convo-2');

    fireEvent.click(screen.getByText('com_ui_delete'));
    mockDeleteOptions.current?.onSuccess?.({}, mockDeleteVars.current!);

    expect(mockNewConversation).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('replaces the chat when the deleted one is still the open one', () => {
    renderDialog(() => 'convo-1');

    fireEvent.click(screen.getByText('com_ui_delete'));
    mockDeleteOptions.current?.onSuccess?.({}, mockDeleteVars.current!);

    expect(mockNewConversation).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
  });

  it('returns to the fixed assistant after deleting the active LEAF chat', () => {
    mockUser.provider = 'leaf';
    renderDialog(() => 'convo-1');
    fireEvent.click(screen.getByText('com_ui_delete'));
    mockDeleteOptions.current?.onSuccess?.({}, mockDeleteVars.current!);
    expect(mockNewConversation).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('/assistant', {
      replace: true,
      state: { existingMasterOnly: true },
    });
  });

  it('does not navigate if the account changes before deletion completes', () => {
    const view = renderDialog(() => 'convo-1');
    fireEvent.click(screen.getByText('com_ui_delete'));
    mockUser = { id: 'other', provider: 'local' };
    view.rerender(
      <DeleteConversationDialog
        conversationId="convo-1"
        title="Hello"
        retainView={jest.fn()}
        setShowDeleteDialog={jest.fn()}
        getCurrentConversationId={() => 'convo-1'}
      />,
    );
    mockDeleteOptions.current?.onSuccess?.({}, mockDeleteVars.current!);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('does not replace a navigation selected while deletion is pending', () => {
    renderDialog(() => 'convo-1');
    fireEvent.click(screen.getByText('com_ui_delete'));
    const token = beginConversationIntent(0);
    mockDeleteOptions.current?.onSuccess?.({}, mockDeleteVars.current!);
    expect(mockNavigate).not.toHaveBeenCalled();
    endConversationIntent(0, token);
  });
});
