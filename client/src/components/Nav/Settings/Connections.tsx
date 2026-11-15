import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '@librechat/client';
import type { WhatsAppCompanySetupLine } from 'librechat-data-provider';
import {
  useWhatsAppConnection,
  useWhatsAppConnectionAction,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppCompanySetup, useWhatsAppSession } from '~/data-provider/Leaf/whatsapp';
import { useWhatsAppReviewMode } from '~/data-provider/Leaf/whatsappReviewMode';
import { isWhatsAppSessionInvalid } from '~/components/Leaf/WhatsApp/errors';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

function CompanyConnection({
  userId,
  account,
  enabled,
  governed,
}: {
  userId: string;
  account: WhatsAppCompanySetupLine;
  enabled: boolean;
  governed: boolean;
}) {
  const localize = useLocalize();
  const review = useWhatsAppReviewMode(userId, account.accountId, governed);
  const [qrRequested, setQrRequested] = useState(false);
  const pairingAllowed =
    account.numberType === 'private' || account.policy?.receivingEnabled === true;
  const requestQrData = qrRequested && account.canPair && pairingAllowed;
  const connection = useWhatsAppConnection(userId, account.accountId, enabled, requestQrData);
  const action = useWhatsAppConnectionAction(userId, account.accountId);
  const refetch = connection.refetch;
  const [notice, setNotice] = useState(false);
  const [now, setNow] = useState(Date.now());
  const state = connection.isError ? undefined : connection.data;
  const resumeNeedsPairing =
    isAxiosError<{ error_code?: string }>(action.error) &&
    action.error.response?.data?.error_code === 'WHATSAPP_CONNECTION_AUTH_REQUIRED';
  const expiresAt = state?.qrExpiresAt;
  const stoppedWhileEnabled = state?.phase === 'stopped' && state.desiredRunning;
  const canManagePrivateReceiving =
    enabled &&
    connection.active &&
    !connection.isLoading &&
    !connection.isError &&
    account.numberType === 'private' &&
    account.identity === 'verified' &&
    !!state?.lastConnectedAt &&
    state.phase !== 'pairing' &&
    state.phase !== 'stopping';

  useEffect(() => {
    if (!action.error && !state?.errorCode) return;
    setNotice(true);
    const timeout = window.setTimeout(() => setNotice(false), 6000);
    return () => window.clearTimeout(timeout);
  }, [action.error, state?.errorCode]);

  useEffect(() => {
    if (!expiresAt) return;
    const timeout = window.setTimeout(
      () => void refetch(),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [expiresAt, refetch]);

  useEffect(() => {
    if (!expiresAt) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [expiresAt]);

  const secondsRemaining = expiresAt
    ? Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000))
    : 0;
  const expiryTime = `${Math.floor(secondsRemaining / 60)
    .toString()
    .padStart(2, '0')}:${(secondsRemaining % 60).toString().padStart(2, '0')}`;

  const requestQr = () => {
    setQrRequested(true);
    if (state?.phase === 'pairing') {
      return;
    }
    action.mutate({ kind: 'start' });
  };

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
      {connection.isError && (
        <p role="status">
          {localize(
            isWhatsAppSessionInvalid(connection.error)
              ? 'com_ui_whatsapp_session_required'
              : 'com_ui_whatsapp_connection_status_unavailable',
          )}
        </p>
      )}
      {state?.verifiedConnected && (
        <p role="status">{localize('com_ui_whatsapp_connection_connected')}</p>
      )}
      {account.numberType === 'private' &&
        state?.lastConnectedAt &&
        !state.desiredRunning && (
          <p role="status">{localize('com_ui_whatsapp_connection_stopped')}</p>
        )}
      {canManagePrivateReceiving && state && (
        <Button
          variant="outline"
          size="sm"
          disabled={action.isLoading}
          onClick={() => {
            setQrRequested(false);
            action.mutate({ kind: state.desiredRunning ? 'stop' : 'resume' });
          }}
        >
          {localize(
            state.desiredRunning
              ? 'com_ui_whatsapp_receive_stop'
              : 'com_ui_whatsapp_receive_start',
          )}
        </Button>
      )}
      {governed && (
        <fieldset className="space-y-2" disabled={!review.active || review.mutation.isLoading}>
          <legend className="font-medium">{localize('com_ui_whatsapp_review_mode_title')}</legend>
          {review.query.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
          {(review.query.isError || review.mutation.isError) && (
            <p role="alert">{localize('com_ui_whatsapp_review_mode_error')}</p>
          )}
          {review.active && review.query.data && (
            <>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`review-${account.accountId}`}
                  checked={review.query.data.mode === 'risk_policy'}
                  onChange={() => review.mutation.mutate('risk_policy')}
                />
                {localize('com_ui_whatsapp_review_mode_risk')}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`review-${account.accountId}`}
                  checked={review.query.data.mode === 'manual_review'}
                  onChange={() => review.mutation.mutate('manual_review')}
                />
                {localize('com_ui_whatsapp_review_mode_manual')}
              </label>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_whatsapp_review_mode_description')}
              </p>
            </>
          )}
        </fieldset>
      )}
      {stoppedWhileEnabled && (
        <p role="status">{localize('com_ui_whatsapp_connection_stopped_retry')}</p>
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
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_qr_expires_in', { time: expiryTime })}
            </p>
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
        <div className="flex flex-wrap gap-2">
          {!qrRequested && (
            <Button variant="outline" size="sm" disabled={action.isLoading} onClick={requestQr}>
              {localize('com_ui_whatsapp_request_qr')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={action.isLoading}
            onClick={() => {
              setQrRequested(false);
              action.mutate({ kind: 'cancel' });
            }}
          >
            {localize('com_ui_whatsapp_cancel_pairing')}
          </Button>
        </div>
      )}
      {notice && (
        <p role="alert">
          {localize(
            resumeNeedsPairing
              ? 'com_ui_whatsapp_connection_auth_required'
              : 'com_ui_whatsapp_error',
          )}
        </p>
      )}
      {enabled &&
        account.canPair &&
        pairingAllowed &&
        (connection.isError ||
          action.isError ||
          stoppedWhileEnabled ||
          state?.phase === 'failed' ||
          state?.phase === 'expired') && (
          <Button
            variant="outline"
            size="sm"
            disabled={action.isLoading}
            onClick={() => {
              setQrRequested(true);
              action.mutate({ kind: 'start' });
            }}
          >
            {localize('com_ui_whatsapp_retry')}
          </Button>
        )}
      {enabled &&
        account.canPair &&
        pairingAllowed &&
        !connection.isError &&
        !action.isError &&
        (state?.phase === 'idle' || (state?.phase === 'stopped' && !state.desiredRunning)) && (
          <Button variant="outline" size="sm" disabled={action.isLoading} onClick={requestQr}>
            {localize('com_ui_whatsapp_request_qr')}
          </Button>
        )}
      {qrRequested && state?.phase === 'pairing' && !state.qrCode && (
        <p role="status">{localize('com_ui_whatsapp_qr_preparing')}</p>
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
          governed={features.data?.aiReplyMode === 'native'}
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
