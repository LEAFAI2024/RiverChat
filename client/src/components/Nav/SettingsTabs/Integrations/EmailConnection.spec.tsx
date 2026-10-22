import { fireEvent, render, screen } from '@testing-library/react';
import EmailConnection from './EmailConnection';

const mockUseMCPServerManager = jest.fn();
const mockOnConfigClick = jest.fn();

jest.mock('~/hooks', () => ({
  activateCatalog: jest.fn(),
  useLocalize: () => (key: string) => key,
  useMCPServerManager: () => mockUseMCPServerManager(),
}));

jest.mock('~/components/MCP/MCPConfigDialog', () => ({
  __esModule: true,
  default: ({ serverName }: { serverName: string }) => (
    <div data-testid="email-config-dialog">{serverName}</div>
  ),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockUseMCPServerManager.mockReturnValue({
    availableMCPServers: [],
    mcpServersReady: true,
    isLoading: false,
    getServerStatusIconProps: jest.fn(() => ({ onConfigClick: mockOnConfigClick })),
    getConfigDialogProps: jest.fn(() => null),
  });
});

it('explains when the deployment has no configured email MCP server', () => {
  render(<EmailConnection />);
  expect(screen.getByText('com_ui_email_mcp_not_configured')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('opens the configured email server account fields without exposing stored values', () => {
  let configOpen = false;
  const onConfigClick = jest.fn(() => {
    configOpen = true;
  });
  const getConfigDialogProps = jest.fn(() => configOpen ? ({
    isOpen: true,
    serverName: 'email',
    fieldsSchema: { password: { title: 'Mailbox password' } },
  }) : null);
  mockUseMCPServerManager.mockReturnValue({
    availableMCPServers: [
      { serverName: 'email', config: { customUserVars: { password: { title: 'Mailbox password' } } } },
    ],
    mcpServersReady: true,
    isLoading: false,
    getServerStatusIconProps: jest.fn(() => ({ onConfigClick })),
    getConfigDialogProps,
  });

  const { rerender } = render(<EmailConnection />);
  expect(screen.queryByTestId('email-config-dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_connection_configure' }));
  expect(onConfigClick).toHaveBeenCalledTimes(1);
  rerender(<EmailConnection />);
  expect(screen.getByTestId('email-config-dialog')).toHaveTextContent('email');
});

it('shows loading and supports retry when server configuration cannot be loaded', () => {
  mockUseMCPServerManager.mockReturnValue({ mcpServersReady: false, isLoading: false });
  const { rerender } = render(<EmailConnection />);
  expect(document.querySelector('[class*="animate-pulse"]')).toBeInTheDocument();

  const refetchServerList = jest.fn();
  mockUseMCPServerManager.mockReturnValue({
    availableMCPServers: [],
    mcpServersReady: true,
    isLoading: false,
    isServerListError: true,
    refetchServerList,
  });
  rerender(<EmailConnection />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetchServerList).toHaveBeenCalledTimes(1);
  expect(screen.getByText('com_ui_email_connection_load_failed')).toBeInTheDocument();
});
