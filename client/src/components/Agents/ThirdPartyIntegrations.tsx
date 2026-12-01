import { useEffect, useMemo, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { PlugZap } from 'lucide-react';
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

type IntegrationId = 'googleDrive' | 'googleCalendar' | 'googleContacts' | 'oneDrive';

interface IntegrationDefinition {
  id: IntegrationId;
  titleKey: TranslationKeys;
  descriptionKey: TranslationKeys;
  brand: 'google' | 'microsoft';
  matches: (server: MCPServerDefinition) => boolean;
}

function BrandIcon({ brand }: { brand: IntegrationDefinition['brand'] }) {
  if (brand === 'google') {
    return (
      // Brand colors are intrinsic to these vendor marks; card surfaces remain theme-driven.
      <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.75 3.27-8.1Z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.29-2.65l-3.57-2.77c-.99.66-2.25 1.06-3.72 1.06-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0 0 12 23Z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.11a6.6 6.6 0 0 1 0-4.22V7.05H2.15a11 11 0 0 0 0 9.9l3.69-2.84Z"
        />
        <path
          fill="#EA4335"
          d="M12 4.36c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0a11 11 0 0 0-9.85 7.05l3.69 2.84C6.71 7.29 9.14 4.36 12 4.36Z"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true">
      <path fill="#F25022" d="M1 1h10.5v10.5H1z" />
      <path fill="#7FBA00" d="M12.5 1H23v10.5H12.5z" />
      <path fill="#00A4EF" d="M1 12.5h10.5V23H1z" />
      <path fill="#FFB900" d="M12.5 12.5H23V23H12.5z" />
    </svg>
  );
}

function getUrl(server: MCPServerDefinition): string | undefined {
  return 'url' in server.config ? server.config.url : undefined;
}

function hasLabel(server: MCPServerDefinition, pattern: RegExp): boolean {
  return pattern.test(`${server.serverName} ${server.config.title ?? ''}`);
}

function hasGoogleEndpoint(
  server: MCPServerDefinition,
  product: 'drive' | 'calendar' | 'contacts',
): boolean {
  const urlValue = getUrl(server);
  if (!urlValue) {
    return false;
  }
  try {
    const url = new URL(urlValue);
    const hostname =
      product === 'contacts' ? 'people.googleapis.com' : `${product}mcp.googleapis.com`;
    const pathname = product === 'contacts' ? /^\/mcp\/v1\/?$/ : /^\/mcp\/v1(?:self)?\/?$/;
    return url.hostname === hostname && pathname.test(url.pathname);
  } catch {
    return false;
  }
}

const integrations: IntegrationDefinition[] = [
  {
    id: 'googleDrive',
    titleKey: 'com_agents_integration_google_drive',
    descriptionKey: 'com_agents_integration_google_drive_description',
    brand: 'google',
    matches: (server) =>
      hasGoogleEndpoint(server, 'drive') || hasLabel(server, /google[\s._-]*drive/i),
  },
  {
    id: 'googleCalendar',
    titleKey: 'com_agents_integration_google_calendar',
    descriptionKey: 'com_agents_integration_google_calendar_description',
    brand: 'google',
    matches: (server) =>
      hasGoogleEndpoint(server, 'calendar') || hasLabel(server, /google[\s._-]*calendar/i),
  },
  {
    id: 'googleContacts',
    titleKey: 'com_agents_integration_google_contacts',
    descriptionKey: 'com_agents_integration_google_contacts_description',
    brand: 'google',
    matches: (server) =>
      hasGoogleEndpoint(server, 'contacts') || hasLabel(server, /google[\s._-]*contacts/i),
  },
  {
    id: 'oneDrive',
    titleKey: 'com_agents_integration_onedrive',
    descriptionKey: 'com_agents_integration_onedrive_description',
    brand: 'microsoft',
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
  } = useMCPServerManager({ observeToolAuthorization: true });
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
                  <BrandIcon brand={integration.brand} />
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
