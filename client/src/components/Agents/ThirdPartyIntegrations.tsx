import { useEffect, useMemo, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { CalendarDays, Cloud, HardDrive, PlugZap } from 'lucide-react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { MCPServerStatus } from 'librechat-data-provider';
import type { MCPServerDefinition, TranslationKeys } from '~/hooks';
import {
  activateCatalog,
  useHasAccess,
  useLocalize,
  useMCPServerManager,
} from '~/hooks';
import McpOAuthDialog from '~/components/MCP/McpOAuthDialog';
import { useMCPRefresh } from '~/hooks/MCP/useMCPRefresh';
import { cn } from '~/utils';

type IntegrationId = 'googleDrive' | 'googleCalendar' | 'oneDrive';

interface IntegrationDefinition {
  id: IntegrationId;
  titleKey: TranslationKeys;
  descriptionKey: TranslationKeys;
  icon: typeof HardDrive;
  matches: (server: MCPServerDefinition) => boolean;
}

function getUrl(server: MCPServerDefinition): string | undefined {
  return 'url' in server.config ? server.config.url : undefined;
}

function hasLabel(server: MCPServerDefinition, pattern: RegExp): boolean {
  return pattern.test(`${server.serverName} ${server.config.title ?? ''}`);
}

function hasGoogleEndpoint(server: MCPServerDefinition, product: 'drive' | 'calendar'): boolean {
  const urlValue = getUrl(server);
  if (!urlValue) {
    return false;
  }
  try {
    const url = new URL(urlValue);
    return (
      url.hostname === `${product}mcp.googleapis.com` &&
      /^\/mcp\/v1(?:self)?\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

const integrations: IntegrationDefinition[] = [
  {
    id: 'googleDrive',
    titleKey: 'com_agents_integration_google_drive',
    descriptionKey: 'com_agents_integration_google_drive_description',
    icon: HardDrive,
    matches: (server) =>
      hasGoogleEndpoint(server, 'drive') || hasLabel(server, /google[\s._-]*drive/i),
  },
  {
    id: 'googleCalendar',
    titleKey: 'com_agents_integration_google_calendar',
    descriptionKey: 'com_agents_integration_google_calendar_description',
    icon: CalendarDays,
    matches: (server) =>
      hasGoogleEndpoint(server, 'calendar') || hasLabel(server, /google[\s._-]*calendar/i),
  },
  {
    id: 'oneDrive',
    titleKey: 'com_agents_integration_onedrive',
    descriptionKey: 'com_agents_integration_onedrive_description',
    icon: Cloud,
    matches: (server) =>
      getUrl(server) != null && hasLabel(server, /(?:microsoft[\s._-]*)?one[\s._-]*drive/i),
  },
];

function getStatusLabel(
  localize: ReturnType<typeof useLocalize>,
  status?: MCPServerStatus,
): string {
  if (status?.connectionState === 'connected') {
    return localize('com_nav_mcp_status_connected');
  }
  if (status?.connectionState === 'connecting') {
    return localize('com_nav_mcp_status_connecting');
  }
  if (status?.connectionState === 'error') {
    return localize('com_nav_mcp_status_error');
  }
  if (!status) {
    return localize('com_agents_integration_status_unknown');
  }
  if (status?.requiresOAuth) {
    return localize('com_nav_mcp_status_needs_auth');
  }
  return localize('com_nav_mcp_status_disconnected');
}

export default function ThirdPartyIntegrations() {
  const localize = useLocalize();
  const canUseMCP = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.USE,
  });
  const canCreateMCP = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.CREATE,
  });
  const {
    availableMCPServers,
    isLoading,
    connectionStatus,
    initializeServer,
    getOAuthUrl,
    isInitializing,
  } = useMCPServerManager();
  const [oauthServerName, setOAuthServerName] = useState<string | null>(null);

  useEffect(() => {
    activateCatalog('mcpServers');
  }, []);
  useMCPRefresh({ enabled: canUseMCP && !isLoading && availableMCPServers.length > 0 });

  const cards = useMemo(
    () =>
      integrations.map((integration) => ({
        integration,
        server: availableMCPServers.find(integration.matches),
      })),
    [availableMCPServers],
  );

  const handleConnect = async (serverName: string) => {
    const response = await initializeServer(serverName, false);
    if (response?.oauthRequired && response.oauthUrl) {
      setOAuthServerName(serverName);
    }
  };

  return (
    <section
      aria-labelledby="third-party-integrations-heading"
      className="border-border-light mt-10 border-t pt-8"
    >
      <div className="mb-5">
        <h2 id="third-party-integrations-heading" className="text-text-primary text-xl font-semibold">
          {localize('com_agents_integrations_heading')}
        </h2>
        <p className="text-text-secondary mt-1 text-sm">
          {localize('com_agents_integrations_description')}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 pb-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map(({ integration, server }) => {
          const Icon = integration.icon;
          const status = server ? connectionStatus?.[server.serverName] : undefined;
          const initializing = server ? isInitializing(server.serverName) : false;
          const configured = server != null;
          const connected = status?.connectionState === 'connected';
          const showConnect = configured && canUseMCP && !initializing && !connected;
          const oauthUrl = server ? getOAuthUrl(server.serverName) : undefined;

          return (
            <article
              key={integration.id}
              className="border-border-light bg-surface-card high-contrast:border-border-medium flex min-w-0 flex-col rounded-theme-surface border p-5"
              aria-labelledby={`${integration.id}-title`}
            >
              <div className="flex items-start gap-3">
                <div className="bg-surface-tertiary text-text-secondary flex size-11 shrink-0 items-center justify-center rounded-xl">
                  <Icon className="size-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 id={`${integration.id}-title`} className="text-text-primary font-medium">
                    {localize(integration.titleKey)}
                  </h3>
                  <p className="text-text-secondary mt-1 text-sm">
                    {localize(integration.descriptionKey)}
                  </p>
                </div>
              </div>

              <div className="mt-5 flex min-h-10 items-center justify-between gap-3">
                <p
                  className={cn(
                    'text-text-secondary flex items-center gap-2 text-sm',
                    connected && 'text-status-success',
                  )}
                  role="status"
                >
                  {isLoading ? (
                    <>
                      <Spinner className="size-4" />
                      {localize('com_agents_integrations_loading')}
                    </>
                  ) : !canUseMCP ? (
                    localize('com_agents_integration_access_unavailable')
                  ) : !configured ? (
                    localize('com_agents_integration_setup_required')
                  ) : (
                    getStatusLabel(localize, status)
                  )}
                </p>
                {showConnect && server && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleConnect(server.serverName)}
                    aria-label={localize('com_agents_integration_connect', {
                      0: server.config.title || server.serverName,
                    })}
                  >
                    <PlugZap className="size-4" aria-hidden="true" />
                    {localize('com_agents_integration_connect', {
                      0: server.config.title || server.serverName,
                    })}
                  </Button>
                )}
                {!configured && canCreateMCP && !isLoading && (
                  <span className="text-text-secondary text-xs">
                    {localize('com_agents_integration_admin_setup')}
                  </span>
                )}
              </div>

              {server && (
                <p className="text-text-secondary mt-1 truncate text-xs" title={server.serverName}>
                  {server.config.title || server.serverName}
                </p>
              )}
              {server && oauthUrl && (
                <McpOAuthDialog
                  open={oauthServerName === server.serverName && initializing}
                  onOpenChange={(open) => {
                    if (!open) {
                      setOAuthServerName(null);
                    }
                  }}
                  serverName={server.config.title || server.serverName}
                  oauthUrl={oauthUrl}
                  iconUrl={server.config.iconPath}
                />
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
