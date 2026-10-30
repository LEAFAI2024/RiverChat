import { Button, useToastContext } from '@librechat/client';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { PermissionConfig } from '~/components/ui';
import { useUpdateNextcloudRolePermissionsMutation } from '~/data-provider';
import NextcloudFileResources from './NextcloudFileResources';
import { AdminSettingsDialog } from '~/components/ui';
import CompanyMailboxes from './CompanyMailboxes';
import PersonalEmailOwner from './PersonalEmailOwner';
import { useLocalize } from '~/hooks';

const permissions: PermissionConfig[] = [
  { permission: Permissions.USE, labelKey: 'com_ui_nextcloud_allow_use' },
  { permission: Permissions.READ, labelKey: 'com_ui_nextcloud_allow_read' },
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
  const calendarMutation = useUpdateNextcloudRolePermissionsMutation(
    PermissionTypes.NEXTCLOUD_CALENDAR,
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
          selectRoleById
          trigger={<Button variant="outline">{localize('com_ui_nextcloud_email')}</Button>}
        />
        <AdminSettingsDialog
          permissionType={PermissionTypes.NEXTCLOUD_FILES}
          sectionKey="com_ui_nextcloud_files"
          permissions={permissions}
          menuId="nextcloud-files-role-dropdown"
          mutation={filesMutation}
          showAdminWarning={false}
          selectRoleById
          trigger={<Button variant="outline">{localize('com_ui_nextcloud_files')}</Button>}
        />
        <AdminSettingsDialog
          permissionType={PermissionTypes.NEXTCLOUD_CALENDAR}
          sectionKey="com_ui_nextcloud_calendar"
          permissions={permissions}
          menuId="nextcloud-calendar-role-dropdown"
          mutation={calendarMutation}
          showAdminWarning={false}
          selectRoleById
          trigger={<Button variant="outline">{localize('com_ui_nextcloud_calendar')}</Button>}
        />
      </div>
      <p className="text-text-secondary text-xs">{localize('com_ui_nextcloud_access_notice')}</p>
      <CompanyMailboxes />
      <NextcloudFileResources />
      <PersonalEmailOwner />
    </div>
  );
}
