import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BrowserPasswordCredentialSummary } from 'librechat-data-provider';
import { PasswordsPanel } from './Passwords';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => {
    const strings = jest.requireActual('~/locales/en/translation.json');
    return strings[key] ?? key;
  },
}));

const existing: BrowserPasswordCredentialSummary = {
  id: 'saved-login',
  hostname: 'example.com',
  username: 'test-user',
  origin: 'https://example.com',
  passwordPresent: true,
  updatedAt: '2026-11-29T00:00:00.000Z',
};

function renderPasswords(entries: BrowserPasswordCredentialSummary[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PasswordsPanel
        userId="test-user"
        conversationId="test-conversation"
        entries={entries}
        loading={false}
        loadFailed={false}
      />
    </QueryClientProvider>,
  );
}

function fillPassword(password: string, confirmation: string) {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Confirm password'), {
    target: { value: confirmation },
  });
}

function submit() {
  fireEvent.submit(screen.getByRole('button', { name: 'Save login' }).closest('form')!);
}

describe('PasswordsPanel confirmation', () => {
  beforeEach(() => {
    jest.spyOn(dataService, 'createBrowserPassword').mockResolvedValue({ entry: existing });
    jest.spyOn(dataService, 'updateBrowserPassword').mockResolvedValue({ entry: existing });
  });

  afterEach(cleanup);

  it('shows a website example and accurately describes the stored password and visible username', () => {
    renderPasswords();
    expect(screen.getByLabelText('Website')).toHaveAttribute('placeholder', 'https://example.com');
    expect(screen.getByLabelText('Website')).toHaveAccessibleDescription(
      'For example: https://example.com — enter the website you sign in to.',
    );
    expect(screen.getByRole('note')).toHaveTextContent('password is encrypted');
    expect(screen.getByRole('note')).toHaveTextContent('username remains visible');
    expect(screen.getByRole('note')).toHaveTextContent('Saving a login does not authorize its use');
  });

  it('blocks mismatched values, focuses confirmation, and accepts a corrected exact match', async () => {
    renderPasswords();
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'example.com' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'test-user' } });
    fillPassword('test secret ', 'test secret');
    submit();
    expect(dataService.createBrowserPassword).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('passwords do not match');
    expect(screen.getByLabelText('Confirm password')).toHaveFocus();
    for (let attempt = 0; attempt < 4; attempt++) {
      fillPassword('test secret ', `wrong confirmation ${attempt}`);
      submit();
      expect(dataService.createBrowserPassword).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Save login' })).toBeEnabled();
    }
    fillPassword('test secret ', 'test secret ');
    submit();
    await waitFor(() =>
      expect(dataService.createBrowserPassword).toHaveBeenCalledWith({
        site: 'example.com',
        username: 'test-user',
        password: 'test secret ',
        conversationId: 'test-conversation',
      }),
    );
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
  });

  it('requires confirmation when replacing a saved password and clears both fields after failure', async () => {
    jest.spyOn(dataService, 'updateBrowserPassword').mockRejectedValue(new Error('failure'));
    renderPasswords([existing]);
    fireEvent.click(screen.getByRole('button', { name: /Edit saved login for/ }));
    fillPassword('replacement', '');
    submit();
    expect(dataService.updateBrowserPassword).not.toHaveBeenCalled();
    fillPassword('replacement', 'replacement');
    submit();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not save'));
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
  });

  it('preserves a saved password when both fields are left blank during a username edit', async () => {
    renderPasswords([existing]);
    fireEvent.click(screen.getByRole('button', { name: /Edit saved login for/ }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'updated-user' } });
    submit();
    await waitFor(() =>
      expect(dataService.updateBrowserPassword).toHaveBeenCalledWith('saved-login', {
        site: 'example.com',
        username: 'updated-user',
        conversationId: 'test-conversation',
      }),
    );
  });

  it('clears both secret fields when cancelling an edit', () => {
    renderPasswords([existing]);
    fireEvent.click(screen.getByRole('button', { name: /Edit saved login for/ }));
    fillPassword('replacement', 'replacement');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }));
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
  });

  it('clears both secret fields when deleting the login being edited', async () => {
    jest.spyOn(dataService, 'deleteBrowserPassword').mockResolvedValue(undefined);
    renderPasswords([existing]);
    fireEvent.click(screen.getByRole('button', { name: /Edit saved login for/ }));
    fillPassword('replacement', 'replacement');
    fireEvent.click(screen.getByRole('button', { name: /Delete saved login for/ }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Add a login' })).toBeVisible());
    expect(dataService.deleteBrowserPassword).toHaveBeenCalledWith(
      'saved-login',
      'test-conversation',
    );
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
  });
});
