import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import FilexPage from './Page';

let mockAllowed = true;
jest.mock('./Workspace', () => () => <div>{'FileX workspace'}</div>);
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
});

it('opens the FileX workspace through the shared guarded shell', async () => {
  render(
    <MemoryRouter initialEntries={['/files']}>
      <FilexPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText('FileX workspace')).toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.getByRole('link', { name: 'com_ui_filex_back_to_chat' })).toHaveAttribute(
    'href',
    '/c/new',
  );
});

it('does not render the Files layout when role access is denied', () => {
  mockAllowed = false;
  render(
    <MemoryRouter initialEntries={['/files']}>
      <FilexPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('com_ui_nextcloud_data_not_connected')).toBeNull();
  expect(screen.getByRole('link', { name: 'com_ui_filex_back_to_chat' })).toHaveAttribute(
    'href',
    '/c/new',
  );
});

it('keeps the return path to the bound chat even when Files access is denied', () => {
  mockAllowed = false;
  render(
    <MemoryRouter initialEntries={['/files?conversationId=acceptance-chat']}>
      <FilexPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'com_ui_filex_back_to_chat' })).toHaveAttribute(
    'href',
    '/c/acceptance-chat',
  );
});
