import { fireEvent, render, screen } from '@testing-library/react';
import Status from './Status';

jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    Button: ({ children, ...props }: React.ComponentProps<'button'>) =>
      React.createElement('button', props, children),
  };
});

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) =>
    ({
      com_ui_whatsapp_error: "WhatsApp couldn't complete that request. Try again.",
      com_ui_whatsapp_session_required: 'Please sign in again to continue using WhatsApp.',
      com_ui_whatsapp_migration_read_only:
        'This WhatsApp archive is read-only after migration review.',
      com_ui_whatsapp_retry: 'Retry',
      com_ui_whatsapp_avatar_load_error: 'Chat photos could not be loaded.',
      com_ui_whatsapp_schema_error: 'The linked WhatsApp store uses an unsupported schema.',
      com_ui_whatsapp_revision_error: 'Reload server settings before saving again.',
    })[key] ?? key,
}));

function requestError(errorCode: string) {
  return Object.assign(new Error('Request failed'), {
    isAxiosError: true,
    response: { data: { error_code: errorCode } },
  });
}

test.each(['WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY', 'WHATSAPP_ACCOUNT_QUARANTINED'])(
  'does not offer Retry when the server marks an archived account %s',
  (errorCode) => {
    render(<Status error={requestError(errorCode)} retry={jest.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'This WhatsApp archive is read-only after migration review.',
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  },
);

test('keeps Retry for a temporary source failure and dispatches it on click', () => {
  const retry = jest.fn();
  render(<Status error={requestError('WHATSAPP_SOURCE_UNAVAILABLE')} retry={retry} />);

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

  expect(retry).toHaveBeenCalledTimes(1);
});

test('shows sign-in guidance without Retry or private details for an invalid session', () => {
  render(<Status error={requestError('SESSION_INVALID')} retry={jest.fn()} />);

  expect(screen.getByRole('alert')).toHaveTextContent(
    'Please sign in again to continue using WhatsApp.',
  );
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(screen.queryByText('Request failed')).not.toBeInTheDocument();
});

test('identifies an avatar failure without claiming the WhatsApp service is unavailable', () => {
  const retry = jest.fn();
  render(
    <Status
      purpose="avatars"
      error={requestError('WHATSAPP_AVATAR_PROVIDER_FAILED')}
      retry={retry}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Chat photos could not be loaded.');
  expect(
    screen.queryByText("WhatsApp couldn't complete that request. Try again."),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test('keeps invalid-session guidance for avatar requests', () => {
  render(<Status purpose="avatars" error={requestError('SESSION_INVALID')} retry={jest.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Please sign in again to continue using WhatsApp.',
  );
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});
