import { useSettingsContext } from '~/components/Nav/Settings/context';
import CompanyMailboxes from './CompanyMailboxes';
import PrivateAccount from './PrivateAccount';
import { useLocalize } from '~/hooks';

/**
 * Email settings have two distinct ownership scopes. A user's private mailbox
 * is always managed by that user; shared company mailboxes are managed only by
 * an administrator. Keep both scopes together in the Email area so neither is
 * hidden among general account preferences.
 */
export default function EmailSettings() {
  const localize = useLocalize();
  const { isAdmin } = useSettingsContext();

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
    </div>
  );
}
