import { act, fireEvent, render, screen } from '@testing-library/react';
import PrivateAccount from './PrivateAccount';

const mockUsePrivateEmailMailboxes = jest.fn();
const mockUseConnectPrivateEmailMailbox = jest.fn();
const mockUsePrivateEmailReviewMode = jest.fn();
const mockReviewMutate = jest.fn();
const mockMutate = jest.fn();
const mockRefetch = jest.fn();
const mockGetResponseErrorCode = jest.fn();
const mockGetResponseStatus = jest.fn();

jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailMailboxes: (...args: unknown[]) => mockUsePrivateEmailMailboxes(...args),
  useConnectPrivateEmailMailbox: (...args: unknown[]) => mockUseConnectPrivateEmailMailbox(...args),
  usePrivateEmailReviewMode: (...args: unknown[]) => mockUsePrivateEmailReviewMode(...args),
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'owner-a', email: 'owner@example.test' } }),
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/utils', () => ({
  getResponseErrorCode: (...args: unknown[]) => mockGetResponseErrorCode(...args),
  getResponseStatus: (...args: unknown[]) => mockGetResponseStatus(...args),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockGetResponseErrorCode.mockReturnValue(undefined);
  mockGetResponseStatus.mockReturnValue(undefined);
  mockUsePrivateEmailMailboxes.mockReturnValue({
    data: { mailboxes: [] },
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
  });
  mockUseConnectPrivateEmailMailbox.mockReturnValue({ isLoading: false, mutate: mockMutate });
  mockUsePrivateEmailReviewMode.mockReturnValue({
    query: { data: { mode: 'risk_policy' }, isLoading: false, isError: false },
    mutation: { mutate: mockReviewMutate, isLoading: false, isError: false },
  });
});

it('connects the signed-in user’s own email and clears the password after success', () => {
  const { rerender } = render(<PrivateAccount />);
  expect(screen.getByLabelText('com_ui_email_connection_address')).toHaveValue(
    'owner@example.test',
  );
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_address'), {
    target: { value: 'owner@example.test' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_password'), {
    target: { value: 'synthetic-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_connect' }));

  expect(mockUsePrivateEmailMailboxes).toHaveBeenCalledWith('owner-a', true);
  expect(mockUseConnectPrivateEmailMailbox).toHaveBeenCalledWith('owner-a');
  expect(mockMutate).toHaveBeenCalledWith(
    { emailAddress: 'owner@example.test', password: 'synthetic-secret' },
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
  const options = mockMutate.mock.calls[0][1] as { onSuccess: () => void };
  act(() => options.onSuccess());
  expect(screen.getByLabelText('com_ui_email_connection_password')).toHaveValue('');
  expect(screen.getByLabelText('com_ui_email_connection_address')).toHaveValue(
    'owner@example.test',
  );

  mockUsePrivateEmailMailboxes.mockReturnValue({
    data: {
      mailboxes: [
        {
          id: '0123456789abcdef01234567',
          emailAddress: 'owner@example.test',
          authMode: 'password',
          active: true,
          revision: 1,
        },
      ],
    },
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
  });
  rerender(<PrivateAccount />);
  expect(
    screen.getByText('owner@example.test · com_ui_email_connection_active'),
  ).toBeInTheDocument();
  expect(mockUsePrivateEmailReviewMode).toHaveBeenCalledWith('owner-a', '0123456789abcdef01234567');
  fireEvent.click(screen.getByRole('radio', { name: 'com_ui_whatsapp_review_mode_manual' }));
  expect(mockReviewMutate).toHaveBeenCalledWith('manual_review');
});

it('shows the provider credential rejection without disclosing server diagnostics', () => {
  render(<PrivateAccount />);
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_address'), {
    target: { value: 'owner@example.test' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_password'), {
    target: { value: 'synthetic-secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_connect' }));
  const options = mockMutate.mock.calls[0][1] as { onError: (error: unknown) => void };
  mockGetResponseErrorCode.mockReturnValue('EMAIL_CONNECT_VERIFICATION_FAILED');
  act(() => options.onError(new Error('safe synthetic failure')));

  expect(screen.getByRole('alert')).toHaveTextContent(
    'com_ui_email_connection_credentials_rejected',
  );
  expect(screen.queryByText('synthetic-secret')).not.toBeInTheDocument();
});

it('submits an optional provider login name from Advanced settings', () => {
  render(<PrivateAccount />);
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_address'), {
    target: { value: 'owner@example.test' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_password'), {
    target: { value: 'synthetic-secret' },
  });
  fireEvent.click(screen.getByText('com_ui_email_connection_advanced'));
  fireEvent.change(screen.getByLabelText('com_ui_email_connection_login_username'), {
    target: { value: 'owner-alias' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_connect' }));

  expect(mockMutate).toHaveBeenCalledWith(
    {
      emailAddress: 'owner@example.test',
      password: 'synthetic-secret',
      authUsername: 'owner-alias',
    },
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
});

it('shows loading and service-unavailable states with retry', () => {
  mockUsePrivateEmailMailboxes.mockReturnValue({ isLoading: true });
  const { rerender } = render(<PrivateAccount />);
  expect(document.querySelector('[class*="animate-pulse"]')).toBeInTheDocument();

  mockUsePrivateEmailMailboxes.mockReturnValue({
    isLoading: false,
    isError: true,
    refetch: mockRefetch,
  });
  rerender(<PrivateAccount />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_connection_unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);

  mockUsePrivateEmailMailboxes.mockReturnValue({
    isLoading: false,
    isError: true,
    error: { response: { status: 403, data: { code: 'LEAF_FEATURE_DENIED' } } },
    refetch: mockRefetch,
  });
  mockGetResponseErrorCode.mockReturnValue('LEAF_FEATURE_DENIED');
  mockGetResponseStatus.mockReturnValue(403);
  rerender(<PrivateAccount />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_connection_access_denied');
  expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
});

it('explains that the LEAF session must be restored after a scoped-session 401', () => {
  mockUsePrivateEmailMailboxes.mockReturnValue({
    isLoading: false,
    isError: true,
    error: {
      response: { status: 401, data: { code: 'LEAF_ROLE_SCOPE_SESSION_INVALID' } },
    },
    refetch: mockRefetch,
  });
  mockGetResponseErrorCode.mockReturnValue('LEAF_ROLE_SCOPE_SESSION_INVALID');
  mockGetResponseStatus.mockReturnValue(401);

  render(<PrivateAccount />);

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_session_required');
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeInTheDocument();
});
