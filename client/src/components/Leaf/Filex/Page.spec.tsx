import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import FilexPage from './Page';

let mockAllowed = true;
const mockShare = jest.fn();
jest.mock('./Workspace', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({
      onShareActionChange,
    }: {
      onShareActionChange?: (action: {
        count: number;
        disabled: boolean;
        onShare: () => void;
      }) => void;
    }) =>
      React.createElement(
        'div',
        null,
        React.createElement(
          'button',
          {
            type: 'button',
            onClick: () => onShareActionChange?.({ count: 2, disabled: false, onShare: mockShare }),
          },
          'Select files',
        ),
        'FileX workspace',
      ),
  };
});
// Keep the real chat-return hook; the LEAF-only navigation service is unused by this native fixture.
jest.mock('~/data-provider/Leaf/useMasterConversation', () => ({
  __esModule: true,
  default: () => ({ open: jest.fn() }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 'native-user', role: 'MANAGER', provider: 'local' },
    isAuthenticated: true,
  }),
}));
const renderPage = (children: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
};
function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    roles: { MANAGER: {} },
    user: { role: 'MANAGER' },
    roleLoadFailed: false,
  }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => mockAllowed }));
beforeEach(() => {
  mockAllowed = true;
  mockShare.mockClear();
});

it('opens the FileX workspace through the shared guarded shell', async () => {
  renderPage(
    <MemoryRouter initialEntries={['/files']}>
      <FilexPage />
      <Location />
    </MemoryRouter>,
  );
  expect(await screen.findByText('FileX workspace')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Select files' }));
  const shareButton = await screen.findByRole('button', { name: 'com_ui_filex_share_with_ai' });
  expect(shareButton.closest('header')).toBeInTheDocument();
  fireEvent.click(shareButton);
  expect(mockShare).toHaveBeenCalledTimes(1);
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_back_to_chat' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/c/new');
});

it('returns to the same saved conversation through the real return-hook contract', async () => {
  renderPage(
    <MemoryRouter initialEntries={['/files?conversationId=saved-chat']}>
      <FilexPage />
      <Location />
    </MemoryRouter>,
  );
  expect(await screen.findByText('FileX workspace')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_back_to_chat' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/c/saved-chat');
  expect(screen.getByTestId('location')).not.toHaveTextContent('/c/new');
});

it('does not render the Files layout when role access is denied', () => {
  mockAllowed = false;
  renderPage(
    <MemoryRouter initialEntries={['/files']}>
      <FilexPage />
      <Location />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('com_ui_filex_data_not_connected')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_back_to_chat' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/c/new');
});

it('keeps the return path to the bound chat even when Files access is denied', () => {
  mockAllowed = false;
  renderPage(
    <MemoryRouter initialEntries={['/files?conversationId=acceptance-chat']}>
      <FilexPage />
      <Location />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_back_to_chat' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/c/acceptance-chat');
});
