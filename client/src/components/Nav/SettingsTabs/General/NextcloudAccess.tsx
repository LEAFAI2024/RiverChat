import { Button, useToastContext } from '@librechat/client';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { PermissionConfig } from '~/components/ui';
import { useUpdateNextcloudRolePermissionsMutation } from '~/data-provider';
import { AdminSettingsDialog } from '~/components/ui';
import CompanyMailboxes from './CompanyMailboxes';
import { useLocalize } from '~/hooks';

const permissions: PermissionConfig[] = [
  { permission: Permissions.USE, labelKey: 'com_ui_nextcloud_allow_use' },
  { permission: Permissions.READ, labelKey: 'com_ui_nextcloud_allow_read' },
  { permission: Permissions.CREATE, labelKey: 'com_ui_nextcloud_allow_create' },
  { permission: Permissions.UPDATE, labelKey: 'com_ui_nextcloud_allow_update' },
  { permission: Permissions.DELETE, labelKey: 'com_ui_nextcloud_allow_delete' },
];

export default function NextcloudAccess() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const mutationOptions = {
    onSuccess: () => showToast({ status: 'success', message: localize('com_ui_saved') }),
    onError: () =>
      showToast({ status: 'error', message: localize('com_ui_error_save_admin_settings') }),
  };
  const emailMutation = useUpdateNextcloudRolePermissionsMutation(
    PermissionTypes.NEXTCLOUD_EMAIL,
    mutationOptions,
  );
  const filesMutation = useUpdateNextcloudRolePermissionsMutation(
    PermissionTypes.NEXTCLOUD_FILES,
    mutationOptions,
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <AdminSettingsDialog
          permissionType={PermissionTypes.NEXTCLOUD_EMAIL}
          sectionKey="com_ui_nextcloud_email"
          permissions={permissions}
          menuId="nextcloud-email-role-dropdown"
          mutation={emailMutation}
          showAdminWarning={false}
          trigger={<Button variant="outline">{localize('com_ui_nextcloud_email')}</Button>}
        />
        <AdminSettingsDialog
          permissionType={PermissionTypes.NEXTCLOUD_FILES}
          sectionKey="com_ui_nextcloud_files"
          permissions={permissions}
          menuId="nextcloud-files-role-dropdown"
          mutation={filesMutation}
          showAdminWarning={false}
          trigger={<Button variant="outline">{localize('com_ui_nextcloud_files')}</Button>}
        />
      </div>
      <p className="text-text-secondary text-xs">{localize('com_ui_nextcloud_access_notice')}</p>
      <CompanyMailboxes />
    </div>
  );
}
