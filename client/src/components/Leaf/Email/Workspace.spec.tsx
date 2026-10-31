import { render, screen } from '@testing-library/react';
import EmailWorkspace from './Workspace';

let mockConfig: {
  data?: { interface?: { roundcubeUrl?: string } };
  isLoading: boolean;
  isError: boolean;
};
let mockAllowed = true;

jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) =>
    mockAllowed ? children : <p>{'Denied'}</p>,
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => mockConfig }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

beforeEach(() => {
  mockAllowed = true;
  mockConfig = { data: { interface: {} }, isLoading: false, isError: false };
});

it('shows the configured webmail in the email page', () => {
  mockConfig.data = { interface: { roundcubeUrl: 'https://mail.example.com/' } };
  render(<EmailWorkspace />);
  expect(screen.getByTitle('com_ui_email_title')).toHaveAttribute(
    'src',
    'https://mail.example.com/',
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
