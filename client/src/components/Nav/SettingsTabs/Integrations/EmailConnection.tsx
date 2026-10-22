import { useEffect } from 'react';
import { Mail } from 'lucide-react';
import { Button, Skeleton } from '@librechat/client';
import { activateCatalog, useLocalize, useMCPServerManager } from '~/hooks';
import MCPConfigDialog from '~/components/MCP/MCPConfigDialog';

const EMAIL_SERVER_NAME = 'email';

export default function EmailConnection() {
  const localize = useLocalize();
  const {
    availableMCPServers,
    mcpServersReady,
    isLoading,
    isServerListError,
    refetchServerList,
    getServerStatusIconProps,
    getConfigDialogProps,
  } = useMCPServerManager();

  useEffect(() => {
    activateCatalog('mcpServers');
  }, []);

  if (!mcpServersReady || isLoading) {
    return <Skeleton className="h-16 w-full rounded-lg" />;
  }

  if (isServerListError) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-text-secondary text-sm">
          {localize('com_ui_email_connection_load_failed')}
        </p>
        <Button type="button" variant="outline" onClick={() => void refetchServerList()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  const server = availableMCPServers.find(({ serverName }) => serverName === EMAIL_SERVER_NAME);
  const configDialogProps = server ? getConfigDialogProps() : null;

  if (!server || !server.config.customUserVars || Object.keys(server.config.customUserVars).length === 0) {
    return (
      <div className="space-y-1">
        <p className="text-text-primary flex items-center gap-2 text-sm font-medium">
          <Mail className="h-4 w-4" aria-hidden="true" />
          {localize('com_ui_settings_label_email_account')}
        </p>
        <p className="text-text-secondary text-sm">{localize('com_ui_email_mcp_not_configured')}</p>
      </div>
    );
  }

  const { onConfigClick, serverStatus } = getServerStatusIconProps(EMAIL_SERVER_NAME);
  const statusKey =
    serverStatus?.connectionState === 'connected'
      ? 'com_ui_email_connection_active'
      : 'com_ui_email_connection_setup';

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1">
        <p className="text-text-primary flex items-center gap-2 text-sm font-medium">
          <Mail className="h-4 w-4" aria-hidden="true" />
          {localize('com_ui_settings_label_email_account')}
        </p>
        <p className="text-text-secondary text-sm">{localize(statusKey)}</p>
      </div>
      <Button type="button" variant="outline" onClick={onConfigClick}>
        {localize('com_ui_email_connection_configure')}
      </Button>
      {configDialogProps && <MCPConfigDialog {...configDialogProps} />}
    </div>
  );
}
