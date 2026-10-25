import { fireEvent, render, screen } from '@testing-library/react';
import EmailLayout from './EmailLayout';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

it('keeps the historical disconnected state explicit without fabricated messages', () => {
  render(
    <EmailLayout
      connectionMessage="com_ui_nextcloud_native_api_unavailable"
      connectionVariant="warning"
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_data_not_connected');
  expect(screen.getByRole('button', { name: 'com_ui_nextcloud_compose' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'com_ui_nextcloud_search_email' })).toBeDisabled();
  expect(document.querySelector('iframe')).toBeNull();
});

it('preserves desktop and mobile folder selection after extraction', () => {
  render(
    <EmailLayout
      connectionMessage="com_ui_nextcloud_native_api_unavailable"
      connectionVariant="warning"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_folder_sent' }));
  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_folder_sent' })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'com_ui_nextcloud_folder_archive' },
  });
  expect(
    screen.getByRole('heading', { name: 'com_ui_nextcloud_folder_archive' }),
  ).toBeInTheDocument();
});
