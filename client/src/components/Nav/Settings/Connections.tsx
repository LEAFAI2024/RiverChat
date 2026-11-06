import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '@librechat/client';
import type { WhatsAppCompanySetupLine } from 'librechat-data-provider';
import {
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppCompanySetup, useWhatsAppSession } from '~/data-provider/Leaf/whatsapp';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

function CompanyConnection({
  userId,
  account,
  enabled,
}: {
  userId: string;
  account: WhatsAppCompanySetupLine;
  enabled: boolean;
}) {
  const localize = useLocalize();
  const connection = useWhatsAppConnection(userId, account.accountId, enabled);
  const action = useWhatsAppConnectionAction(userId, account.accountId);
  const start = action.mutate;
  const refetch = connection.refetch;
  const attempted = useRef(false);
  const [notice, setNotice] = useState(false);
  const state = connection.data;
  const expiresAt = state?.qrExpiresAt;
  const pairingAllowed =
    account.numberType === 'private' || account.policy?.receivingEnabled === true;

  useEffect(() => {
    if (
      !enabled ||
      !connection.active ||
      connection.isError ||
      !account.canPair ||
      !pairingAllowed ||
      !state ||
      state.desiredRunning ||
      attempted.current
    )
      return;
    attempted.current = true;
    start({ kind: 'start' });
  }, [
    enabled,
    connection.active,
    connection.isError,
    account.canPair,
    pairingAllowed,
    start,
    state,
  ]);

  useEffect(() => {
    if (!connection.error && !action.error && !state?.errorCode) return;
    setNotice(true);
    const timeout = window.setTimeout(() => setNotice(false), 6000);
    return () => window.clearTimeout(timeout);
  }, [connection.error, action.error, state?.errorCode]);

  useEffect(() => {
    if (!expiresAt) return;
    const timeout = window.setTimeout(
      () => void refetch(),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [expiresAt, refetch]);

  return (
    <div className="space-y-3">
      <p className="font-medium">{account.phoneNumber}</p>
      <p className="text-text-secondary text-sm">
        {localize(
          account.numberType === 'private'
            ? 'com_ui_whatsapp_number_private'
            : 'com_ui_whatsapp_number_company',
        )}
      </p>
      {account.numberType === 'company' && !account.policy && (
        <p role="status">{localize('com_ui_whatsapp_policy_missing')}</p>
      )}
      {account.numberType === 'company' && account.policy && (
        <>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_policy_receiving', {
              state: localize(
                account.policy.receivingEnabled
                  ? 'com_ui_whatsapp_policy_enabled'
                  : 'com_ui_whatsapp_policy_disabled',
              ),
            })}
          </p>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_policy_summary', {
              state: localize(
                account.policy.dailySummaryEnabled
                  ? 'com_ui_whatsapp_policy_enabled'
                  : 'com_ui_whatsapp_policy_disabled',
              ),
              timeZone: account.policy.timeZone,
            })}
          </p>
        </>
      )}
      {!enabled && <p role="status">{localize('com_ui_whatsapp_qr_unavailable')}</p>}
      {enabled && account.identity === 'pending' && pairingAllowed && !account.canPair && (
        <p role="status">{localize('com_ui_whatsapp_pairing_admin_required')}</p>
      )}
      {connection.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {state?.verifiedConnected && (
        <p role="status">{localize('com_ui_whatsapp_connection_connected')}</p>
      )}
      {enabled &&
        connection.active &&
        !connection.isError &&
        account.canPair &&
        pairingAllowed &&
        state?.phase === 'pairing' &&
        state.qrCode &&
        expiresAt &&
        Date.parse(expiresAt) > Date.now() && (
          <div className="w-fit max-w-full space-y-2">
            <p>{localize('com_ui_whatsapp_scan_qr')}</p>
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
      {enabled && account.canPair && pairingAllowed && state?.phase === 'pairing' && (
        <Button
          variant="outline"
          size="sm"
          disabled={action.isLoading}
          onClick={() => action.mutate({ kind: 'cancel' })}
        >
          {localize('com_ui_whatsapp_cancel_pairing')}
        </Button>
      )}
      {notice && <p role="alert">{localize('com_ui_whatsapp_error')}</p>}
      {enabled &&
        account.canPair &&
        pairingAllowed &&
        (connection.isError ||
          action.isError ||
          state?.phase === 'failed' ||
          state?.phase === 'expired') && (
          <Button
            variant="outline"
            size="sm"
            disabled={action.isLoading}
            onClick={() => {
              attempted.current = true;
              start({ kind: 'start' });
            }}
          >
            {localize('com_ui_whatsapp_retry')}
          </Button>
        )}
    </div>
  );
}

function AccountConnections({ userId }: { userId: string }) {
  const localize = useLocalize();
  const accounts = useWhatsAppCompanySetup(userId);
  const features = useWhatsAppFeatures(userId);
  const assigned = accounts.active && !accounts.isError ? (accounts.data?.lines ?? []) : [];

  return (
    <section className="text-text-primary min-w-0 space-y-4">
      <h3 className="font-semibold">{localize('com_ui_whatsapp_title')}</h3>
      {!accounts.active && <p role="alert">{localize('com_ui_leaf_session_locked')}</p>}
      {((accounts.isFetching && !accounts.data) || features.isLoading) && (
        <p role="status">{localize('com_ui_loading')}</p>
      )}
      {(accounts.isError || features.isError) && (
        <p role="alert">{localize('com_ui_whatsapp_error')}</p>
      )}
      {accounts.data && assigned.length === 0 && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_no_assigned_numbers')}
        </p>
      )}
      {assigned.map((account) => (
        <CompanyConnection
          key={account.accountId}
          userId={userId}
          account={account}
          enabled={features.data?.connections === true}
        />
      ))}
    </section>
  );
}

export default function Connections() {
  const localize = useLocalize();
  const { user, isAuthenticated } = useAuthContext();
  const { session } = useWhatsAppSession(user?.id ?? '');
  if (!isAuthenticated || user?.provider !== 'leaf')
    return <p role="alert">{localize('com_ui_leaf_session_locked')}</p>;
  return <AccountConnections key={`${user.id}:${session.generation}`} userId={user.id} />;
}
