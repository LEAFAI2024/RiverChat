import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmailWorkspace from './Workspace';

let mockConfig: {
  data?: { interface?: { roundcubeUrl?: string } };
  isLoading: boolean;
  isError: boolean;
};
let mockAllowed = true;
let mockUserId = 'user-a';

jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) =>
    mockAllowed ? children : <p>{'Denied'}</p>,
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockConfig }));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: mockUserId } }),
  useLocalize: () => (key: string) => key,
}));

beforeEach(() => {
  mockAllowed = true;
  mockUserId = 'user-a';
  window.sessionStorage.clear();
  mockConfig = { data: { interface: {} }, isLoading: false, isError: false };
});

it('opens the Roundcube logout route before showing email', async () => {
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  render(<EmailWorkspace />);
  const frame = await screen.findByTitle('com_ui_email_title');
  expect(frame).toHaveAttribute('src', 'https://mail.example.com/?_task=logout');
  fireEvent.load(frame);
  expect(frame).toHaveAttribute('src', 'https://mail.example.com/?_task=logout');
});

it('does not reuse a Roundcube session recorded in the tab', async () => {
  window.sessionStorage.setItem('riverchat-roundcube-session', 'user-a|https://mail.example.com');
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  render(<EmailWorkspace />);

  await waitFor(() =>
    expect(screen.getByTitle('com_ui_email_title')).toHaveAttribute(
      'src',
      'https://mail.example.com/?_task=logout',
    ),
  );
});

it('clears the prior Roundcube session when the RiverChat user changes', async () => {
  window.sessionStorage.setItem('riverchat-roundcube-session', 'user-a|https://mail.example.com');
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  const view = render(<EmailWorkspace />);
  const frame = await screen.findByTitle('com_ui_email_title');
  await waitFor(() =>
    expect(frame).toHaveAttribute('src', 'https://mail.example.com/?_task=logout'),
  );

  mockUserId = 'user-b';
  view.rerender(<EmailWorkspace />);
  await waitFor(() => expect(screen.getByTitle('com_ui_email_title')).not.toBe(frame));
  expect(screen.getByTitle('com_ui_email_title')).toHaveAttribute(
    'src',
    'https://mail.example.com/?_task=logout',
  );
});

it('provides an explicit account switch that logs out of Roundcube', async () => {
  window.sessionStorage.setItem('riverchat-roundcube-session', 'user-a|https://mail.example.com');
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  render(<EmailWorkspace />);
  const frame = await screen.findByTitle('com_ui_email_title');
  await waitFor(() =>
    expect(frame).toHaveAttribute('src', 'https://mail.example.com/?_task=logout'),
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_switch_account' }));
  await waitFor(() => expect(screen.getByTitle('com_ui_email_title')).not.toBe(frame));
  expect(screen.getByTitle('com_ui_email_title')).toHaveAttribute(
    'src',
    'https://mail.example.com/?_task=logout',
  );
});

it('does not embed mail without permission', () => {
  mockAllowed = false;
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  render(<EmailWorkspace />);
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});

it('distinguishes an unconfigured URL from a configuration error', () => {
  const { rerender } = render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_not_configured');
  mockConfig = { isLoading: false, isError: true };
  rerender(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_config_failed');
});

it('rejects an unsafe configured URL', () => {
  mockConfig.data = { interface: { roundcubeUrl: 'http://mail.example.com/' } };
  render(<EmailWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_invalid_config');
  expect(screen.queryByTitle('com_ui_email_title')).not.toBeInTheDocument();
});
