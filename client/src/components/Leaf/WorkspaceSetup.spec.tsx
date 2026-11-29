import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WorkspaceSetup from './WorkspaceSetup';

const mockLogout = jest.fn();
const mockSelectRoom = { isLoading: false, mutateAsync: jest.fn() };
const mockProjects = { data: [] as Array<{ groupId: string; name: string }> };
const mockCurrentRoom = jest.fn(() => ({ room: null as unknown }));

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
  useSelectLeafRoom: () => mockSelectRoom,
}));
jest.mock('~/data-provider/Leaf/availableProjects', () => ({
  useAvailableRiverChatProjects: () => ({
    data: mockProjects.data,
    error: null,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock('~/data-provider/Leaf/context', () => ({
  currentContext: () => mockCurrentRoom(),
}));
jest.mock('~/components/Nav/SettingsTabs/Email/EmailSettings', () => () => null);
jest.mock('~/components/Nav/Settings/Connections', () => () => null);

beforeEach(() => {
  mockLogout.mockReset();
  mockSelectRoom.mutateAsync.mockReset();
  mockCurrentRoom.mockReturnValue({ room: null });
  mockProjects.data = [];
});

it('gives a user with no enabled projects a clear exit and a responsive setup layout', () => {
  render(
    <MemoryRouter initialEntries={['/setup']}>
      <WorkspaceSetup />
    </MemoryRouter>,
  );

  expect(
    screen.getByRole('heading', {
      name: 'com_ui_rc_setup_no_enabled_projects_title',
    }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'com_ui_rc_setup_retry' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_nav_log_out' }));
  expect(mockLogout).toHaveBeenCalledWith('/login');

  const main = screen.getByRole('main');
  expect(main.className).toContain('min-h-dvh');
  expect(main.firstElementChild?.className).toContain('lg:grid-cols-[0.8fr_1.2fr]');
});

it('keeps setup open and preselects the already-saved authorized workspace', async () => {
  const room = { type: 'single', groupIds: ['764'], state: 'READY' };
  mockCurrentRoom.mockReturnValue({ room });
  mockProjects.data = [{ groupId: '764', name: 'Hillcrest' }];
  mockSelectRoom.mutateAsync.mockResolvedValue(room);

  render(
    <MemoryRouter initialEntries={['/setup']}>
      <WorkspaceSetup />
    </MemoryRouter>,
  );

  const option = await screen.findByRole('radio', { name: 'Hillcrest' });
  expect(option).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_continue' }));

  expect(
    await screen.findByRole('heading', {
      name: 'com_ui_rc_setup_email_heading',
    }),
  ).toBeTruthy();
  expect(mockSelectRoom.mutateAsync).toHaveBeenCalledWith({
    type: 'single',
    groupIds: ['764'],
  });
});

it('marks setup complete only when the user enters after reviewing the final step', async () => {
  const accountId = 'user';
  const room = { type: 'single', groupIds: ['764'], state: 'READY' };
  mockCurrentRoom.mockReturnValue({ room });
  mockProjects.data = [{ groupId: '764', name: 'Hillcrest' }];
  mockSelectRoom.mutateAsync.mockResolvedValue(room);

  render(
    <MemoryRouter initialEntries={['/setup']}>
      <WorkspaceSetup />
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_rc_setup_continue' }));
  await screen.findByRole('heading', { name: 'com_ui_rc_setup_email_heading' });
  expect(window.localStorage.getItem(`leaf:workspace-setup-complete:v1:${accountId}`)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', {
    name: 'com_ui_rc_setup_whatsapp_heading',
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', {
    name: 'com_ui_rc_setup_review_heading',
  });
  expect(window.localStorage.getItem(`leaf:workspace-setup-complete:v1:${accountId}`)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_enter' }));
  expect(window.localStorage.getItem(`leaf:workspace-setup-complete:v1:${accountId}`)).toBe(
    'complete',
  );
});
