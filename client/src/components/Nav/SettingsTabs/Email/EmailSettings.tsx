import { Button } from '@librechat/client';
import type { TranslationKeys } from '~/hooks';
import { usePrivateEmailStatus } from '~/data-provider/Leaf/privateEmail';
import { useSettingsContext } from '~/components/Nav/Settings/context';
import { useAuthContext, useLocalize } from '~/hooks';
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

export default function EmailSettings() {
  const localize = useLocalize();
  const { isAdmin } = useSettingsContext();
  const { isAuthenticated, user } = useAuthContext();
  const canCheckEmail = isAuthenticated && user?.provider === 'leaf' && !!user.id;
  const status = usePrivateEmailStatus(user?.id, canCheckEmail);

  let gateMessage: TranslationKeys | undefined;
  let retry: (() => void) | undefined;
  let gateRole: 'status' | 'alert' = 'status';
  if (!canCheckEmail) {
    gateMessage = 'com_ui_leaf_feature_denied';
  } else if (status.isLoading) {
    gateMessage = 'com_ui_loading';
  } else if (status.isError) {
    gateMessage =
      getResponseStatus(status.error) === 403
        ? 'com_ui_leaf_feature_denied'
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
      )}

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
    </div>
  );
}
