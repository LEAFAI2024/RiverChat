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
import {
  useWhatsAppFeatures,
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
} from '~/data-provider/Leaf/whatsappConnection';
import {
  useWhatsAppSummarySettings,
  useWhatsAppSummaries,
} from '~/data-provider/Leaf/whatsappSummary';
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
    return (
      <div role="alert" className="space-y-2 p-4">
        <p>{localize('com_ui_whatsapp_error')}</p>
        {retry && (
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

function RegisterAccount({ userId }: { userId: string }) {
  const localize = useLocalize();
  const id = useId();
  const [label, setLabel] = useState('');
  const [timeZone, setTimeZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const action = useWhatsAppConnectionAction(userId, '');
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        action.mutate({
          kind: 'create',
          input: { label: label.trim(), timeZone: timeZone.trim() },
        });
      }}
    >
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`${id}-label`}>{localize('com_ui_whatsapp_account_label')}</Label>
        <Input
          id={`${id}-label`}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          disabled={action.isLoading}
          maxLength={256}
        />
      </div>
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`${id}-zone`}>{localize('com_ui_whatsapp_timezone')}</Label>
        <Input
          id={`${id}-zone`}
          value={timeZone}
          onChange={(event) => setTimeZone(event.target.value)}
          disabled={action.isLoading}
          maxLength={256}
        />
      </div>
      <Button
        variant="outline"
        disabled={action.isLoading || !label.trim() || !timeZone.trim()}
        type="submit"
      >
        {localize('com_ui_whatsapp_create_account')}
      </Button>
      {action.isSuccess && (
        <p role="status" className="text-sm">
          {localize('com_ui_whatsapp_account_created')}
        </p>
      )}
      {action.error && (
        <p role="alert" className="break-words text-sm">
          {localize('com_ui_whatsapp_error')}
        </p>
      )}
    </form>
  );
}

function PhoneConnection({ userId, accountId }: { userId: string; accountId: string }) {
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
            <p className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_phone_unverified')}
            </p>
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
            <p role="alert" className="break-words text-sm">
              {localize('com_ui_whatsapp_error')}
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
          <p>{localize('com_ui_whatsapp_error')}</p>
          <Button variant="outline" size="sm" onClick={() => void connection.refetch()}>
            {localize('com_ui_whatsapp_reload_connection')}
          </Button>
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
            <p role="alert" className="break-words text-sm">
              {localize('com_ui_whatsapp_error')}
            </p>
          )}
        </>
      )}
      {preferences.save.error && (
        <p role="alert" className="break-words text-sm">
          {preferences.save.error.message === 'WHATSAPP_REVISION_CONFLICT'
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
        <p role="alert" className="break-words text-sm">
          {localize('com_ui_whatsapp_error')}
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
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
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
  const [accountId, setAccountId] = useState('');
  const selected = accounts.data?.accounts.find((account) => account.id === accountId);
  return (
    <section aria-labelledby={`${id}-title`} className="text-text-primary min-w-0 space-y-4">
      <h3 id={`${id}-title`} className="font-semibold">
        {localize('com_ui_whatsapp_title')}
      </h3>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_whatsapp_connections_archive')}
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
      {accounts.data?.accounts.length === 0 && !accounts.isError && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_no_account')}
        </p>
      )}
      {accounts.active && accounts.data && features.data?.connections === true && (
        <RegisterAccount userId={userId} />
      )}
      {accounts.data && accounts.data.accounts.length > 0 && (
        <div className="w-full min-w-0 max-w-sm space-y-2">
          <Label htmlFor={`${id}-account`}>{localize('com_ui_whatsapp_account')}</Label>
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger id={`${id}-account`} className="h-10 min-w-0">
              <SelectValue placeholder={localize('com_ui_whatsapp_select_account')} />
            </SelectTrigger>
            <SelectContent>
              {accounts.data.accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {selected && (
        <>
          {features.data?.connections === true && (
            <PhoneConnection
              key={`connection:${selected.id}`}
              userId={userId}
              accountId={selected.id}
            />
          )}
          {features.data?.connections !== true && (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_phone_unverified')}
            </p>
          )}
          <ParticipationSettings
            key={`${selected.id}:${selected.revision}`}
            userId={userId}
            account={selected}
            reload={() => void accounts.refetch()}
          />
          {features.data?.dailySummary === true && (
            <DailySummary key={`summary:${selected.id}`} userId={userId} accountId={selected.id} />
          )}
        </>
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
