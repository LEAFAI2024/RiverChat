import { Button } from '@librechat/client';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { usePrivateEmailStatus } from '~/data-provider/Leaf/privateEmail';
import { useSettingsContext } from '~/components/Nav/Settings/context';
import { useAuthContext, useHasAccess, useLocalize } from '~/hooks';
import CompanyMailboxes from './CompanyMailboxes';
import PrivateAccount from './PrivateAccount';
import { getResponseStatus } from '~/utils';

function GateNotice({
  message,
  onRetry,
  role = 'status',
}: {
  message: TranslationKeys;
  onRetry?: () => void;
  role?: 'status' | 'alert';
}) {
  const localize = useLocalize();
  return (
    <div
      role={role}
      className="border-border-light bg-surface-secondary space-y-2 rounded-lg border p-4"
    >
      <p className="text-text-primary text-sm">{localize(message)}</p>
      {onRetry && (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {localize('com_ui_retry')}
        </Button>
      )}
    </div>
  );
}

/** The navigation entry is role-visible; data and connection actions require Email USE + READ. */
export default function EmailSettings() {
  const localize = useLocalize();
  const { isAdmin } = useSettingsContext();
  const { isAuthenticated, user, roles, roleLoadFailed, retryRoles } = useAuthContext();
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_EMAIL,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_EMAIL,
    permission: Permissions.READ,
  });
  const roleResolved = !!user?.role && !!roles?.[user.role];
  const waitingForRole =
    isAuthenticated && user?.provider === 'leaf' && !!user.role && !roleLoadFailed && !roleResolved;
  const hasEmailAccess =
    isAuthenticated && user?.provider === 'leaf' && canUse === true && canRead === true;
  const status = usePrivateEmailStatus(user?.id, hasEmailAccess && roleResolved);

  let gateMessage: TranslationKeys | undefined;
  let retry: (() => void) | undefined;
  let gateRole: 'status' | 'alert' = 'status';
  if (roleLoadFailed && isAuthenticated && user?.provider === 'leaf') {
    gateMessage = 'com_ui_leaf_roles_load_failed';
    retry = retryRoles;
    gateRole = 'alert';
  } else if (waitingForRole || status.isLoading) {
    gateMessage = 'com_ui_loading';
  } else if (!hasEmailAccess) {
    gateMessage = 'com_ui_email_access_required';
  } else if (status.isError) {
    gateMessage =
      getResponseStatus(status.error) === 403
        ? 'com_ui_email_access_required'
        : 'com_ui_email_service_status_failed';
    if (getResponseStatus(status.error) !== 403) retry = () => void status.refetch();
    gateRole = 'alert';
  } else if (status.data?.configured !== true) {
    gateMessage = 'com_ui_email_service_not_configured';
  }

  return (
    <div className="space-y-5">
      <header className="space-y-1 px-4 pt-3">
        <h2 className="text-text-primary text-base font-medium">
          {localize('com_ui_email_settings_title')}
        </h2>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_email_settings_description')}
        </p>
      </header>

      {gateMessage ? (
        <GateNotice message={gateMessage} onRetry={retry} role={gateRole} />
      ) : (
        <>
          <section
            aria-labelledby="email-private-heading"
            className="border-border-light space-y-3 rounded-xl border p-4"
          >
            <div className="space-y-1">
              <h3 id="email-private-heading" className="text-text-primary text-sm font-medium">
                {localize('com_ui_email_private_scope_title')}
              </h3>
              <p className="text-text-secondary text-xs">
                {localize('com_ui_email_private_scope_description')}
              </p>
            </div>
            <PrivateAccount />
          </section>

          {isAdmin && (
            <section
              aria-labelledby="email-company-heading"
              className="border-border-light space-y-3 rounded-xl border p-4"
            >
              <div className="space-y-1">
                <h3 id="email-company-heading" className="text-text-primary text-sm font-medium">
                  {localize('com_ui_email_company_scope_title')}
                </h3>
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_email_company_scope_description')}
                </p>
              </div>
              <CompanyMailboxes />
            </section>
          )}
        </>
      )}
    </div>
  );
}
