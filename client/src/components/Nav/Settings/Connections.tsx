import { useEffect, useId, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Button,
  Input,
  Switch,
} from '@librechat/client';
import type { WhatsAppCompanyAccount, WhatsAppPersonalAccount } from 'librechat-data-provider';
import {
  useWhatsAppFeatures,
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  useWhatsAppSummarySettings,
  useWhatsAppSummaries,
} from '~/data-provider/Leaf/whatsappSummary';
import { getWhatsAppErrorCode, isWhatsAppSessionInvalid } from '~/components/Leaf/WhatsApp/errors';
import { useWhatsAppAccounts, useWhatsAppSession } from '~/data-provider/Leaf/whatsapp';
import ParticipationSettings from '~/components/Leaf/WhatsApp/Settings';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

function RequestStatus({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error?: Error | null;
  retry?: () => void;
}) {
  const localize = useLocalize();
  if (error) {
    const sessionInvalid = isWhatsAppSessionInvalid(error);
    return (
      <div role="alert" className="space-y-2 p-4">
        <p>
          {localize(sessionInvalid ? 'com_ui_whatsapp_session_required' : 'com_ui_whatsapp_error')}
        </p>
        {retry && !sessionInvalid && (
          <Button variant="outline" size="sm" onClick={retry} disabled={loading}>
            {localize('com_ui_whatsapp_retry')}
          </Button>
        )}
      </div>
    );
  }
  return loading ? (
    <p role="status" className="p-4">
      {localize('com_ui_loading')}
    </p>
  ) : null;
}

function PhoneConnection({
  userId,
  accountId,
  assignedCompanyLine = false,
}: {
  userId: string;
  accountId: string;
  assignedCompanyLine?: boolean;
}) {
  const localize = useLocalize();
  const connection = useWhatsAppConnection(userId, accountId);
  const { refetch } = connection;
  const action = useWhatsAppConnectionAction(userId, accountId);
  const [now, setNow] = useState(Date.now());
  const expires = connection.data?.qrExpiresAt;
  useEffect(() => {
    if (!expires) return;
    setNow(Date.now());
    const timer = setTimeout(
      () => {
        setNow(Date.now());
        void refetch();
      },
      Math.max(0, Date.parse(expires) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expires, refetch]);
  const state = connection.data;
  const phaseKeys = {
    idle: 'com_ui_whatsapp_connection_idle',
    pairing: 'com_ui_whatsapp_connection_pairing',
    connected: 'com_ui_whatsapp_connection_connected',
    reconnecting: 'com_ui_whatsapp_connection_reconnecting',
    stopping: 'com_ui_whatsapp_connection_stopping',
    stopped: 'com_ui_whatsapp_connection_stopped',
    expired: 'com_ui_whatsapp_connection_expired',
    failed: 'com_ui_whatsapp_connection_failed',
  } as const;
  return (
    <div className="min-w-0 space-y-3">
      <RequestStatus
        loading={connection.isLoading}
        error={connection.error}
        retry={() => void connection.refetch()}
      />
      {state && (
        <>
          <p role="status" className="text-sm">
            {localize(phaseKeys[state.phase])}
          </p>
          {!state.verifiedConnected && (
            <div className="space-y-1">
              <p className="text-text-secondary text-sm">
                {localize('com_ui_whatsapp_phone_unverified')}
              </p>
              {assignedCompanyLine && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_whatsapp_first_pairing_help')}
                </p>
              )}
            </div>
          )}
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_receive_consent')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={action.isLoading || state.desiredRunning}
              onClick={() => action.mutate({ kind: 'start' })}
            >
              {localize('com_ui_whatsapp_receive_start')}
            </Button>
            <Button
              variant="outline"
              disabled={action.isLoading || !state.desiredRunning}
              onClick={() => action.mutate({ kind: 'stop' })}
            >
              {localize('com_ui_whatsapp_receive_stop')}
            </Button>
          </div>
          {!action.isLoading &&
            state.phase === 'pairing' &&
            state.qrCode &&
            expires &&
            Date.parse(expires) > now && (
              <div className="w-fit max-w-full space-y-2">
                <p className="text-sm">{localize('com_ui_whatsapp_scan_qr')}</p>
                <div className="bg-surface-qr rounded-theme-control p-3">
                  <QRCodeSVG
                    value={state.qrCode}
                    size={192}
                    className="h-auto max-w-full"
                    marginSize={1}
                    title={localize('com_ui_whatsapp_scan_qr')}
                  />
                </div>
              </div>
            )}
          {state.errorCode && (
            <p role="alert" className="text-sm break-words">
              {localize(
                state.errorCode === 'SESSION_INVALID'
                  ? 'com_ui_whatsapp_session_required'
                  : 'com_ui_whatsapp_error',
              )}
            </p>
          )}
        </>
      )}
      {action.isLoading && (
        <p role="status" className="text-sm">
          {localize('com_ui_loading')}
        </p>
      )}
      {action.error && (
        <div role="alert" className="text-sm">
          <p>
            {localize(
              isWhatsAppSessionInvalid(action.error)
                ? 'com_ui_whatsapp_session_required'
                : 'com_ui_whatsapp_error',
            )}
          </p>
          {!isWhatsAppSessionInvalid(action.error) && (
            <Button variant="outline" size="sm" onClick={() => void connection.refetch()}>
              {localize('com_ui_whatsapp_reload_connection')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function DailySummary({ userId, accountId }: { userId: string; accountId: string }) {
  const localize = useLocalize();
  const id = useId();
  const preferences = useWhatsAppSummarySettings(userId, accountId);
  const summaries = useWhatsAppSummaries(userId, accountId);
  const saveError = preferences.save.error;
  const saveErrorCode = getWhatsAppErrorCode(saveError);
  const [date, setDate] = useState('');
  return (
    <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3">
      <h4 id={`${id}-title`} className="font-semibold">
        {localize('com_ui_whatsapp_daily_summary')}
      </h4>
      <RequestStatus
        loading={preferences.isLoading}
        error={preferences.error}
        retry={() => void preferences.refetch()}
      />
      {preferences.data && (
        <>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${id}-enabled`}>
              {localize('com_ui_whatsapp_daily_summary_enable')}
            </Label>
            <Switch
              id={`${id}-enabled`}
              aria-label={localize('com_ui_whatsapp_daily_summary_enable')}
              checked={preferences.data.enabled}
              disabled={preferences.save.isLoading}
              onCheckedChange={(enabled) => {
                if (preferences.data)
                  preferences.save.mutate({ enabled, expectedRevision: preferences.data.revision });
              }}
            />
          </div>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_daily_summary_schedule', {
              time: preferences.data.time,
              timeZone: preferences.data.timeZone,
            })}
          </p>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_summary_contact_scope')}
          </p>
          {preferences.data.lastError && (
            <p role="alert" className="text-sm break-words">
              {localize('com_ui_whatsapp_error')}
            </p>
          )}
        </>
      )}
      {preferences.save.error && (
        <p role="alert" className="text-sm break-words">
          {saveErrorCode === 'SESSION_INVALID'
            ? localize('com_ui_whatsapp_session_required')
            : saveErrorCode === 'WHATSAPP_REVISION_CONFLICT'
              ? localize('com_ui_whatsapp_revision_error')
              : localize('com_ui_whatsapp_error')}
        </p>
      )}
      <Label htmlFor={`${id}-date`}>{localize('com_ui_whatsapp_summary_date')}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={`${id}-date`}
          type="date"
          className="w-full min-w-0 sm:w-auto"
          value={date}
          onChange={(event) => setDate(event.target.value)}
          disabled={summaries.generate.isLoading}
        />
        <Button
          variant="outline"
          onClick={() => summaries.generate.mutate(date)}
          disabled={!date || summaries.generate.isLoading}
        >
          {localize('com_ui_whatsapp_generate_summary')}
        </Button>
      </div>
      {summaries.generate.isLoading && (
        <p role="status" className="text-sm">
          {localize('com_ui_loading')}
        </p>
      )}
      {summaries.generate.error && (
        <p role="alert" className="text-sm break-words">
          {localize(
            isWhatsAppSessionInvalid(summaries.generate.error)
              ? 'com_ui_whatsapp_session_required'
              : 'com_ui_whatsapp_error',
          )}
        </p>
      )}
      {summaries.generate.data?.outcome === 'empty' && (
        <p role="status" className="text-sm">
          {localize('com_ui_whatsapp_summary_empty')}
        </p>
      )}
      <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_summary_scope')}</p>
      <RequestStatus
        loading={summaries.isLoading}
        error={summaries.error}
        retry={() => void summaries.refetch()}
      />
      {summaries.data?.pages
        .flatMap((page) => page.items)
        .map((item) => (
          <article key={item.date} className="border-border-light space-y-2 border-t py-3 text-sm">
            <h5 className="font-semibold">{item.date}</h5>
            {item.state === 'stale' && (
              <p role="alert">{localize('com_ui_whatsapp_summary_stale')}</p>
            )}
            {item.text !== null && (
              <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">{item.text}</p>
            )}
          </article>
        ))}
      {summaries.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={summaries.isFetching}
          onClick={() => void summaries.fetchNextPage()}
        >
          {localize('com_ui_whatsapp_summary_more')}
        </Button>
      )}
    </section>
  );
}

function AccountConnections({ userId }: { userId: string }) {
  const localize = useLocalize();
  const id = useId();
  const accounts = useWhatsAppAccounts(userId);
  const features = useWhatsAppFeatures(userId);
  const [companyAccountId, setCompanyAccountId] = useState('');
  const [personalAccountId, setPersonalAccountId] = useState('');
  const companyAccounts = (accounts.data?.accounts ?? []).filter(
    (account): account is WhatsAppCompanyAccount => account.kind === 'company',
  );
  const assignedCompanyAccounts = companyAccounts.filter(
    (account) => account.assignedToCurrentUser,
  );
  const adminVisibleCompanyAccounts = companyAccounts.filter(
    (account) => !account.assignedToCurrentUser,
  );
  const personalAccounts = (accounts.data?.accounts ?? []).filter(
    (account): account is WhatsAppPersonalAccount => account.kind === 'personal',
  );
  const selectedCompany =
    assignedCompanyAccounts.find((account) => account.id === companyAccountId) ??
    (assignedCompanyAccounts.length === 1 ? assignedCompanyAccounts[0] : undefined);
  const selectedPersonal =
    personalAccounts.find((account) => account.id === personalAccountId) ??
    personalAccounts.find((account) => account.id === accounts.data?.preferredAccountId) ??
    (personalAccounts.length === 1 ? personalAccounts[0] : undefined);
  return (
    <section aria-labelledby={`${id}-title`} className="text-text-primary min-w-0 space-y-4">
      <h3 id={`${id}-title`} className="font-semibold">
        {localize('com_ui_whatsapp_title')}
      </h3>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_whatsapp_company_assignment_help')}
      </p>
      {features.data?.connections === false && (
        <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_qr_unavailable')}</p>
      )}
      <RequestStatus
        loading={features.isLoading}
        error={features.error}
        retry={() => void features.refetch()}
      />
      {!accounts.active && <p role="alert">{localize('com_ui_leaf_session_locked')}</p>}
      {accounts.active && (
        <RequestStatus
          loading={accounts.isFetching}
          error={accounts.error}
          retry={() => void accounts.refetch()}
        />
      )}
      {accounts.data && !accounts.isError && (
        <section aria-labelledby={`${id}-company-title`} className="space-y-3">
          <h4 id={`${id}-company-title`} className="font-semibold">
            {localize('com_ui_whatsapp_company_number')}
          </h4>
          {assignedCompanyAccounts.length === 0 && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_no_company_number')}
            </p>
          )}
          {assignedCompanyAccounts.length > 1 && (
            <div className="w-full max-w-sm min-w-0 space-y-2">
              <Label htmlFor={`${id}-company-account`}>
                {localize('com_ui_whatsapp_assigned_company_number')}
              </Label>
              <Select value={selectedCompany?.id ?? ''} onValueChange={setCompanyAccountId}>
                <SelectTrigger id={`${id}-company-account`} className="h-10 min-w-0">
                  <SelectValue placeholder={localize('com_ui_whatsapp_select_company_number')} />
                </SelectTrigger>
                <SelectContent>
                  {assignedCompanyAccounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {localize('com_ui_whatsapp_company_assigned_option', {
                        phoneNumber: account.phoneNumber,
                        label: account.label,
                      })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {selectedCompany && (
            <div className="border-border-light rounded-theme-control space-y-3 border p-4">
              <div>
                <p className="font-medium">{selectedCompany.phoneNumber}</p>
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_whatsapp_assigned_to_you', { label: selectedCompany.label })}
                </p>
              </div>
              {features.data?.connections !== true && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_whatsapp_phone_unverified')}
                </p>
              )}
              {features.data?.connections === true && (
                <PhoneConnection
                  key={`connection:${selectedCompany.id}`}
                  userId={userId}
                  accountId={selectedCompany.id}
                  assignedCompanyLine
                />
              )}
            </div>
          )}
          {adminVisibleCompanyAccounts.length > 0 && (
            <details className="border-border-light rounded-theme-control border p-3">
              <summary className="cursor-pointer font-medium">
                {localize('com_ui_whatsapp_admin_visible_company_lines')}
              </summary>
              <ul className="text-text-secondary mt-2 space-y-1 text-sm">
                {adminVisibleCompanyAccounts.map((account) => (
                  <li key={account.id}>
                    {localize('com_ui_whatsapp_company_admin_option', {
                      phoneNumber: account.phoneNumber,
                      label: account.label,
                    })}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {personalAccounts.length > 0 && (
        <section
          aria-labelledby={`${id}-personal-title`}
          className="border-border-light rounded-theme-control space-y-3 border p-4"
        >
          <h4 id={`${id}-personal-title`} className="font-semibold">
            {localize('com_ui_whatsapp_personal_archive')}
          </h4>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_personal_archive_help')}
          </p>
          <div className="w-full max-w-sm min-w-0 space-y-2">
            <Label htmlFor={`${id}-personal-account`}>{localize('com_ui_whatsapp_account')}</Label>
            <Select value={selectedPersonal?.id ?? ''} onValueChange={setPersonalAccountId}>
              <SelectTrigger id={`${id}-personal-account`} className="h-10 min-w-0">
                <SelectValue placeholder={localize('com_ui_whatsapp_select_account')} />
              </SelectTrigger>
              <SelectContent>
                {personalAccounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {selectedPersonal && (
            <>
              {features.data?.connections !== true && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_whatsapp_phone_unverified')}
                </p>
              )}
              {features.data?.connections === true && (
                <PhoneConnection
                  key={`connection:${selectedPersonal.id}`}
                  userId={userId}
                  accountId={selectedPersonal.id}
                />
              )}
              <ParticipationSettings
                key={`${selectedPersonal.id}:${selectedPersonal.revision}`}
                userId={userId}
                account={selectedPersonal}
                reload={() => void accounts.refetch()}
              />
              {features.data?.dailySummary === true && (
                <DailySummary
                  key={`summary:${selectedPersonal.id}`}
                  userId={userId}
                  accountId={selectedPersonal.id}
                />
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}

export default function Connections() {
  const localize = useLocalize();
  const { user, isAuthenticated } = useAuthContext();
  const { session } = useWhatsAppSession(user?.id ?? '');
  if (!isAuthenticated || user?.provider !== 'leaf') {
    return <p role="alert">{localize('com_ui_leaf_session_locked')}</p>;
  }
  return <AccountConnections key={`${user.id}:${session.generation}`} userId={user.id} />;
}
