import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { MCPServerDefinition } from '~/hooks';
import ThirdPartyIntegrations from '../ThirdPartyIntegrations';

const mockInitializeServer = jest.fn();
const mockUseMCPServerManager = jest.fn();
const mockUseHasAccess = jest.fn();
let initializing = false;
let activeOAuthUrl: string | undefined;

jest.mock('~/hooks', () => ({
  activateCatalog: jest.fn(),
  useHasAccess: (...args: unknown[]) => mockUseHasAccess(...args),
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    key === 'com_agents_integration_connect' ? `Connect ${values?.[0] ?? ''}` : key,
  useMCPServerManager: (...args: unknown[]) => mockUseMCPServerManager(...args),
}));

jest.mock('~/components/MCP/McpOAuthDialog', () => ({
  __esModule: true,
  default: ({ open, oauthUrl }: { open: boolean; oauthUrl: string }) =>
    open ? <div data-testid="oauth-dialog">{oauthUrl}</div> : null,
}));

jest.mock('~/hooks/MCP/useMCPRefresh', () => ({ useMCPRefresh: jest.fn() }));

const server = (name: string, url: string): MCPServerDefinition =>
  ({
    serverName: name,
    config: { type: 'streamable-http', url, title: name },
    effectivePermissions: 1,
  }) as MCPServerDefinition;

describe('ThirdPartyIntegrations', () => {
  beforeEach(() => {
    initializing = false;
    activeOAuthUrl = undefined;
    mockUseHasAccess.mockReturnValue(true);
    mockInitializeServer.mockReset();
    mockUseMCPServerManager.mockReturnValue({
      availableMCPServers: [],
      isLoading: false,
      connectionStatus: {},
      initializeServer: mockInitializeServer,
      isInitializing: () => false,
      getOAuthUrl: () => undefined,
    });
  });

  it('shows the expandable service catalog without claiming unconfigured services are connected', () => {
    render(<ThirdPartyIntegrations />);

    expect(mockUseMCPServerManager).toHaveBeenCalledWith({ observeToolAuthorization: true });
    expect(screen.getByRole('heading', { name: 'com_agents_integrations_heading' })).toBeVisible();
    expect(screen.getByText('com_agents_integration_google_drive')).toBeVisible();
    expect(screen.getByText('com_agents_integration_google_calendar')).toBeVisible();
    expect(screen.getByText('com_agents_integration_google_contacts')).toBeVisible();
    expect(screen.getByText('com_agents_integration_onedrive')).toBeVisible();
    expect(screen.getAllByText('com_agents_integration_setup_required')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /Connect/ })).not.toBeInTheDocument();
  });

  it('uses the existing MCP initialization and OAuth flow for a configured provider', async () => {
    mockInitializeServer.mockImplementation(async () => {
      initializing = true;
      activeOAuthUrl = 'https://accounts.google.com/authorize?state=opaque';
      return {
        success: true,
        oauthRequired: true,
        oauthUrl: activeOAuthUrl,
      };
    });
    mockUseMCPServerManager.mockReturnValue({
      availableMCPServers: [server('Google Drive', 'https://drivemcp.googleapis.com/mcp/v1self')],
      isLoading: false,
      connectionStatus: {},
      initializeServer: mockInitializeServer,
      isInitializing: () => initializing,
      getOAuthUrl: () => activeOAuthUrl,
    });

    render(<ThirdPartyIntegrations />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Drive' }));

    await waitFor(() => expect(mockInitializeServer).toHaveBeenCalledWith('Google Drive', false));
    expect(await screen.findByTestId('oauth-dialog')).toHaveTextContent(
      'https://accounts.google.com/authorize?state=opaque',
    );
  });

  it('labels a provider connected only when the MCP status reports connected', () => {
    mockUseMCPServerManager.mockReturnValue({
      availableMCPServers: [server('Google Calendar', 'https://calendarmcp.googleapis.com/mcp/v1self')],
      isLoading: false,
      connectionStatus: { 'Google Calendar': { connectionState: 'connected' } },
      initializeServer: mockInitializeServer,
      isInitializing: () => false,
      getOAuthUrl: () => undefined,
    });

    render(<ThirdPartyIntegrations />);

    expect(screen.getByText('com_nav_mcp_status_connected')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Connect Google Calendar' })).not.toBeInTheDocument();
  });

  it('connects Google Contacts independently through the People API MCP endpoint', async () => {
    mockInitializeServer.mockImplementation(async () => {
      initializing = true;
      activeOAuthUrl = 'https://accounts.google.com/authorize?state=contacts';
      return {
        success: true,
        oauthRequired: true,
        oauthUrl: activeOAuthUrl,
      };
    });
    mockUseMCPServerManager.mockReturnValue({
      availableMCPServers: [server('Google Contacts', 'https://people.googleapis.com/mcp/v1')],
      isLoading: false,
      connectionStatus: {},
      initializeServer: mockInitializeServer,
      isInitializing: () => initializing,
      getOAuthUrl: () => activeOAuthUrl,
    });

    render(<ThirdPartyIntegrations />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Contacts' }));

    await waitFor(() =>
      expect(mockInitializeServer).toHaveBeenCalledWith('Google Contacts', false),
    );
    expect(await screen.findByTestId('oauth-dialog')).toHaveTextContent(
      'https://accounts.google.com/authorize?state=contacts',
    );
  });
});
