import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import WorkspaceSetup from './WorkspaceSetup';

const mockLogout = jest.fn();
const mockSelectRoom = { isLoading: false, mutateAsync: jest.fn() };
const mockCompleteSetup = { isLoading: false, mutateAsync: jest.fn() };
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
jest.mock('~/data-provider/Leaf/onboarding', () => ({
  useCompleteLeafWorkspaceSetup: () => mockCompleteSetup,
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
  mockCompleteSetup.mutateAsync.mockReset();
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

it('persists completion on the server only when the user enters after reviewing the final step', async () => {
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

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', {
    name: 'com_ui_rc_setup_whatsapp_heading',
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', {
    name: 'com_ui_rc_setup_review_heading',
  });
  mockCompleteSetup.mutateAsync.mockResolvedValue({
    updated: true,
    leafWorkspaceSetupStatus: 'complete',
  });

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_enter' }));
  await screen.findByRole('button', { name: 'com_ui_rc_setup_enter' });
  expect(mockCompleteSetup.mutateAsync).toHaveBeenCalledTimes(1);
  expect(window.localStorage.length).toBe(0);
});

it('keeps the final step open when the server cannot persist completion', async () => {
  mockCurrentRoom.mockReturnValue({
    room: { type: 'single', groupIds: ['764'], state: 'READY' },
  });
  mockProjects.data = [{ groupId: '764', name: 'Hillcrest' }];
  mockSelectRoom.mutateAsync.mockResolvedValue({
    type: 'single',
    groupIds: ['764'],
    state: 'READY',
  });
  mockCompleteSetup.mutateAsync.mockRejectedValue(new Error('write failed'));

  render(
    <MemoryRouter initialEntries={['/setup']}>
      <WorkspaceSetup />
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_rc_setup_continue' }));
  await screen.findByRole('heading', { name: 'com_ui_rc_setup_email_heading' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', { name: 'com_ui_rc_setup_whatsapp_heading' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_skip' }));
  await screen.findByRole('heading', { name: 'com_ui_rc_setup_review_heading' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_setup_enter' }));

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_rc_setup_completion_failed',
  );
  expect(screen.getByRole('heading', { name: 'com_ui_rc_setup_review_heading' })).toBeTruthy();
  expect(mockCompleteSetup.mutateAsync).toHaveBeenCalledTimes(1);
});
