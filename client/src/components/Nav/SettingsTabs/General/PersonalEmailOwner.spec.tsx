import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PersonalEmailOwner from './PersonalEmailOwner';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  MutationKeys: { assignPersonalEmailOwner: 'assignPersonalEmailOwner', removePersonalEmailOwner: 'removePersonalEmailOwner' },
  dataService: { assignPersonalEmailOwner: jest.fn(), removePersonalEmailOwner: jest.fn() },
}));

beforeEach(() => jest.resetAllMocks());

it('submits distinct owner and Nextcloud identities and clears the password after success', async () => {
  const originalChannel = globalThis.BroadcastChannel;
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
  jest.mocked(dataService.assignPersonalEmailOwner).mockResolvedValue({ success: true });
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><PersonalEmailOwner /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_owner'), { target: { value: 'owner-a' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_nc_id'), { target: { value: 'nc-user' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_username'), { target: { value: 'login-alias' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_app_password'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_personal_email_admin_assign' }));
  await waitFor(() => expect(dataService.assignPersonalEmailOwner).toHaveBeenCalledWith({ ownerId: 'owner-a', nextcloudUserId: 'nc-user', username: 'login-alias', appPassword: 'test-password' }));
  expect(await screen.findByText('com_ui_personal_email_admin_saved_refresh')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText('com_ui_personal_email_app_password')).toHaveValue(''));
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: originalChannel });
});

it('requires explicit confirmation and both identities to remove an assignment', async () => {
  jest.mocked(dataService.removePersonalEmailOwner).mockResolvedValue({ success: true });
  render(<QueryClientProvider client={new QueryClient()}><PersonalEmailOwner /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_owner'), { target: { value: 'owner-a' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_nc_id'), { target: { value: 'nc-user' } });
  const button = screen.getByRole('button', { name: 'com_ui_personal_email_admin_remove' });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByLabelText('com_ui_personal_email_admin_remove_confirm'));
  fireEvent.click(button);
  await waitFor(() => expect(dataService.removePersonalEmailOwner).toHaveBeenCalledWith({ ownerId: 'owner-a', nextcloudUserId: 'nc-user' }));
});

it('reports an assignment failure after a removal failure as an assignment error', async () => {
  jest.mocked(dataService.removePersonalEmailOwner).mockRejectedValue(new Error('remove failed'));
  jest.mocked(dataService.assignPersonalEmailOwner).mockRejectedValue(new Error('assign failed'));
  render(<QueryClientProvider client={new QueryClient()}><PersonalEmailOwner /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_owner'), { target: { value: 'owner-a' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_admin_nc_id'), { target: { value: 'nc-user' } });
  fireEvent.click(screen.getByLabelText('com_ui_personal_email_admin_remove_confirm'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_personal_email_admin_remove' }));
  expect(await screen.findByText('com_ui_personal_email_admin_remove_failed')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_username'), { target: { value: 'login' } });
  fireEvent.change(screen.getByLabelText('com_ui_personal_email_app_password'), { target: { value: 'password' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_personal_email_admin_assign' }));
  expect(await screen.findByText('com_ui_personal_email_admin_failed')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_personal_email_admin_remove_failed')).not.toBeInTheDocument();
});
