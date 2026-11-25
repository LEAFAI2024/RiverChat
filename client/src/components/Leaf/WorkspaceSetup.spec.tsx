import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WorkspaceSetup from './WorkspaceSetup';

const mockLogout = jest.fn();

jest.mock(
  '@librechat/client',
  () => ({
    Button: ({
      children,
      variant: _variant,
      ...props
    }: React.PropsWithChildren<Record<string, unknown>>) => <button {...props}>{children}</button>,
    Spinner: () => null,
  }),
  { virtual: true },
);
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 'user', provider: 'leaf', email: 'user@example.com' },
    logout: mockLogout,
  }),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: () => ({
    context: {
      data: {},
      locked: false,
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: jest.fn(),
    },
  }),
  useOptionalLeafLifecycle: () => ({ accountId: 'user' }),
  useSelectLeafRoom: () => ({ isLoading: false, mutateAsync: jest.fn() }),
}));
jest.mock('~/data-provider/Leaf/availableProjects', () => ({
  useAvailableRiverChatProjects: () => ({
    data: [],
    error: null,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock('~/data-provider/Leaf/context', () => ({
  currentContext: () => ({ room: null }),
}));
jest.mock('~/components/Nav/SettingsTabs/Email/EmailSettings', () => () => null);
jest.mock('~/components/Nav/Settings/Connections', () => () => null);

beforeEach(() => mockLogout.mockReset());

it('gives a user with no enabled projects a clear exit and a responsive setup layout', () => {
  render(
    <MemoryRouter initialEntries={['/setup']}>
      <WorkspaceSetup />
    </MemoryRouter>,
  );

  expect(
    screen.getByRole('heading', { name: 'com_ui_rc_setup_no_enabled_projects_title' }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'com_ui_rc_setup_retry' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_nav_log_out' }));
  expect(mockLogout).toHaveBeenCalledWith('/login');

  const main = screen.getByRole('main');
  expect(main.className).toContain('min-h-dvh');
  expect(main.firstElementChild?.className).toContain('lg:grid-cols-[0.8fr_1.2fr]');
});
