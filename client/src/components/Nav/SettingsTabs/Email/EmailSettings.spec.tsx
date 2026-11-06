import { fireEvent, render, screen } from '@testing-library/react';
import EmailSettings from './EmailSettings';

let mockIsAdmin = false;
let mockCanUseEmail = true;
let mockCanReadEmail = true;
let mockAuthContext: Record<string, unknown>;
let mockStatus: Record<string, unknown>;
let mockStatusArgs: unknown[] | undefined;
const mockRefetchStatus = jest.fn();
const mockUsePrivateEmailStatus = jest.fn();

jest.mock('~/components/Nav/Settings/context', () => ({
  useSettingsContext: () => ({ isAdmin: mockIsAdmin }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => mockAuthContext,
  useHasAccess: ({ permission }: { permission: string }) =>
    permission === 'USE' ? mockCanUseEmail : mockCanReadEmail,
}));
jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailStatus: (...args: unknown[]) => mockUsePrivateEmailStatus(...args),
}));
jest.mock('./PrivateAccount', () => () => <div data-testid="private-mailbox-connection" />);
jest.mock('./CompanyMailboxes', () => () => <div data-testid="company-mailbox-management" />);

function setRole(role = 'STAFF') {
  mockAuthContext = {
    isAuthenticated: true,
    user: { id: 'user-1', role, provider: 'leaf' },
    roles: { [role]: { permissions: {} } },
    roleLoadFailed: false,
    retryRoles: jest.fn(),
  };
}

beforeEach(() => {
  mockIsAdmin = false;
  mockCanUseEmail = true;
  mockCanReadEmail = true;
  setRole();
  mockStatus = { data: { configured: true }, isLoading: false, isError: false };
  mockStatusArgs = undefined;
  mockRefetchStatus.mockClear();
  mockUsePrivateEmailStatus.mockImplementation((userId, enabled) => {
    mockStatusArgs = [userId, enabled];
    return { ...mockStatus, refetch: mockRefetchStatus };
  });
});

it('keeps the Email entry visible while withholding private data and connect controls without USE + READ', () => {
  mockCanReadEmail = false;
  // React Query v4 reports isLoading for a disabled query without cached data.
  mockStatus = { data: undefined, isLoading: true, isError: false };
  render(<EmailSettings />);

  expect(screen.getByText('com_ui_email_access_required')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_loading')).not.toBeInTheDocument();
  expect(screen.queryByTestId('private-mailbox-connection')).not.toBeInTheDocument();
  expect(mockStatusArgs).toEqual(['user-1', false]);
});

it('does not show credential forms until the deployment reports the Email service configured', () => {
  mockStatus = { data: { configured: false }, isLoading: false, isError: false };
  render(<EmailSettings />);

  expect(screen.getByText('com_ui_email_service_not_configured')).toBeInTheDocument();
  expect(screen.queryByTestId('private-mailbox-connection')).not.toBeInTheDocument();
});

it('shows a retry action when service readiness cannot be confirmed', () => {
  mockStatus = { data: undefined, isLoading: false, isError: true };
  render(<EmailSettings />);

  expect(screen.getByText('com_ui_email_service_status_failed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(mockRefetchStatus).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('private-mailbox-connection')).not.toBeInTheDocument();
});

it('waits for the role snapshot instead of showing a false permission denial', () => {
  mockAuthContext = { ...mockAuthContext, roles: undefined };
  render(<EmailSettings />);

  expect(screen.getByText('com_ui_loading')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_email_access_required')).not.toBeInTheDocument();
  expect(screen.queryByTestId('private-mailbox-connection')).not.toBeInTheDocument();
});

it('shows private settings to staff and both ownership scopes to an administrator with access', () => {
  const staff = render(<EmailSettings />);
  expect(screen.getByTestId('private-mailbox-connection')).toBeInTheDocument();
  expect(screen.queryByTestId('company-mailbox-management')).not.toBeInTheDocument();
  staff.unmount();

  mockIsAdmin = true;
  setRole('ADMIN');
  render(<EmailSettings />);
  expect(screen.getByTestId('private-mailbox-connection')).toBeInTheDocument();
  expect(screen.getByTestId('company-mailbox-management')).toBeInTheDocument();
});

it('keeps company mailbox administration available without granting private email access', () => {
  mockIsAdmin = true;
  mockCanUseEmail = false;
  mockCanReadEmail = false;
  setRole('ADMIN');

  render(<EmailSettings />);

  expect(screen.getByText('com_ui_email_access_required')).toBeInTheDocument();
  expect(screen.queryByTestId('private-mailbox-connection')).not.toBeInTheDocument();
  expect(screen.getByTestId('company-mailbox-management')).toBeInTheDocument();
  expect(mockStatusArgs).toEqual(['user-1', false]);
});
