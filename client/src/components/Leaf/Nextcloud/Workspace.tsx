import { lazy, Suspense } from 'react';
import { useLocation } from 'react-router-dom';
import { Alert, Button } from '@librechat/client';
import { CalendarDays, Files } from 'lucide-react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { WorkspaceConnection } from './WorkspacePrimitives';
import { WorkspaceHeader, ConnectionNotice } from './WorkspacePrimitives';
import { useAuthContext, useLocalize } from '~/hooks';
import { useGetStartupConfig } from '~/data-provider';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import FilesWorkspace from './FilesWorkspace';

// Keep the upstream Explorer out of ordinary chat startup.
const FilexWorkspace = lazy(() => import('../Filex/Workspace'));

const appByPath = {
  '/files': {
    titleKey: 'com_ui_filex_files',
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    icon: Files,
  },
  '/nextcloud/files': {
    titleKey: 'com_ui_nextcloud_files',
    urlKey: 'filesUrl',
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    icon: Files,
  },
  '/nextcloud/calendar': {
    titleKey: 'com_ui_nextcloud_calendar',
    urlKey: 'calendarUrl',
    permissionType: PermissionTypes.NEXTCLOUD_CALENDAR,
    icon: CalendarDays,
  },
} as const;

function isSecureNextcloudUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function getAppForPath(pathname: string) {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  return appByPath[normalizedPath as keyof typeof appByPath];
}

function getConnectionStatusKey(value: string | undefined) {
  if (!value) return 'com_ui_nextcloud_url_missing';
  if (!isSecureNextcloudUrl(value)) return 'com_ui_nextcloud_url_invalid';
  return 'com_ui_nextcloud_native_api_unavailable';
}

export default function NextcloudWorkspace({
  children,
}: {
  children?: (connection: WorkspaceConnection) => ReactNode;
} = {}) {
  const location = useLocation();
  const localize = useLocalize();
  const { roles, user, roleLoadFailed, retryRoles } = useAuthContext();
  const app = getAppForPath(location.pathname);
  const { data: startupConfig, isLoading, isError, refetch } = useGetStartupConfig();
  const permissionType = app?.permissionType ?? PermissionTypes.NEXTCLOUD_FILES;
  const canUse = useHasAccess({ permissionType, permission: Permissions.USE });
  const canRead = useHasAccess({ permissionType, permission: Permissions.READ });
  const configuredUrl =
    app && 'urlKey' in app ? startupConfig?.interface?.nextcloud?.[app.urlKey] : undefined;

  if (!app) {
    return null;
  }

  const AppIcon = app.icon;

  if (roleLoadFailed) {
    return (
      <Alert variant="error" className="m-4">
        <p>{localize('com_ui_leaf_roles_load_failed')}</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={retryRoles}>
          {localize('com_ui_retry')}
        </Button>
      </Alert>
    );
  }

  if (user?.role != null && !roles?.[user.role]) {
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  }

  if (!canUse || !canRead) {
    return (
      <div className="p-4">
        <Alert variant="warning">{localize('com_ui_leaf_feature_denied')}</Alert>
      </div>
    );
  }

  if (app.permissionType === PermissionTypes.NEXTCLOUD_FILES) {
    return (
      <main className="flex h-full min-h-0 flex-col">
        <WorkspaceHeader title={app.titleKey} icon={AppIcon} localize={localize} />
        {location.pathname.replace(/\/+$/, '') === '/files' ? (
          <Suspense
            fallback={
              <p role="status" className="p-4">
                {localize('com_ui_loading')}
              </p>
            }
          >
            <FilexWorkspace />
          </Suspense>
        ) : (
          <FilesWorkspace />
        )}
      </main>
    );
  }

  if (isLoading) {
    return (
      <main className="flex h-full min-h-0 flex-col">
        <p role="status" className="p-4">
          {localize('com_ui_loading')}
        </p>
      </main>
    );
  }

  if (isError) {
    return (
      <main className="flex h-full min-h-0 flex-col">
        <div className="p-4">
          <Alert variant="error">{localize('com_ui_nextcloud_config_load_failed')}</Alert>
          <Button variant="outline" className="mt-3" onClick={() => void refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      </main>
    );
  }

  const connection: WorkspaceConnection = {
    connectionMessage: getConnectionStatusKey(configuredUrl),
    connectionVariant: configuredUrl && !isSecureNextcloudUrl(configuredUrl) ? 'error' : 'warning',
  };

  return (
    <main className="flex h-full min-h-0 flex-col">
      <WorkspaceHeader title={app.titleKey} icon={AppIcon} localize={localize} />
      {children ? (
        children(connection)
      ) : (
        <section className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-4 p-6">
          <ConnectionNotice
            message={connection.connectionMessage}
            variant={connection.connectionVariant}
          />
        </section>
      )}
    </main>
  );
}
