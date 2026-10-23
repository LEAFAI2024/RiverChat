import { ArrowLeft } from 'lucide-react';
import { Alert, Button } from '@librechat/client';
import { useLocation, useNavigate } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { useGetStartupConfig } from '~/data-provider';
import useHasAccess from '~/hooks/Roles/useHasAccess';

function getSecureNextcloudUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export default function NextcloudWorkspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const localize = useLocalize();
  const { roles, user, roleLoadFailed, retryRoles } = useAuthContext();
  const isEmail = location.pathname.endsWith('/email');
  const permissionType = isEmail
    ? PermissionTypes.NEXTCLOUD_EMAIL
    : PermissionTypes.NEXTCLOUD_FILES;
  const titleKey = isEmail ? 'com_ui_nextcloud_email' : 'com_ui_nextcloud_files';
  const urlKey = isEmail ? 'emailUrl' : 'filesUrl';
  const { data: startupConfig, isLoading, isError, refetch } = useGetStartupConfig();
  const canUse = useHasAccess({ permissionType, permission: Permissions.USE });
  const canRead = useHasAccess({ permissionType, permission: Permissions.READ });
  const configuredUrl = startupConfig?.interface?.nextcloud?.[urlKey];
  const url = getSecureNextcloudUrl(configuredUrl);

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

  if (!configuredUrl || !url) {
    return (
      <main className="flex h-full min-h-0 flex-col">
        <div className="p-4">
          <Alert variant="warning">
            {configuredUrl
              ? localize('com_ui_nextcloud_url_invalid')
              : localize('com_ui_nextcloud_url_missing')}
          </Alert>
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-full min-h-0 flex-col">
      <header className="border-border-light flex shrink-0 items-center gap-3 border-b px-4 py-3">
        <Button
          variant="outline"
          size="icon"
          aria-label={localize('com_ui_nextcloud_back_to_chat')}
          onClick={() => navigate('/c/new')}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <h1 className="text-lg font-semibold">{localize(titleKey)}</h1>
      </header>
      <p role="note" className="border-border-light text-text-secondary border-b px-4 py-2 text-sm">
        {localize('com_ui_nextcloud_embed_note')}
      </p>
      <iframe
        key={url}
        title={localize(titleKey)}
        src={url}
        className="bg-surface-primary min-h-0 w-full flex-1 border-0"
      />
    </main>
  );
}
