import { render, screen } from '@testing-library/react';
import FilesLayout from './FilesLayout';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

it('preserves the native file table and explicit disconnected state', () => {
  render(
    <FilesLayout
      connectionMessage="com_ui_nextcloud_native_api_unavailable"
      connectionVariant="warning"
    />,
  );
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(screen.getByText('com_ui_nextcloud_file_name')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_data_not_connected');
  expect(screen.getByRole('textbox', { name: 'com_ui_nextcloud_search_files' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_nextcloud_upload' })).toBeDisabled();
  expect(document.querySelector('iframe')).toBeNull();
});

it('preserves an invalid-connection error without rendering external content', () => {
  render(
    <FilesLayout connectionMessage="com_ui_nextcloud_url_invalid" connectionVariant="error" />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_url_invalid');
  expect(screen.getByRole('alert')).toHaveClass('border-alert-error-border');
});
