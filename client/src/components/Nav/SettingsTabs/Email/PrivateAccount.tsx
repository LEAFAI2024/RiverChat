import { useState } from 'react';
import { Mail } from 'lucide-react';
import { Button, Input, Label, SecretInput, Skeleton, Spinner } from '@librechat/client';
import type { FormEvent } from 'react';
import type { TranslationKeys } from '~/hooks';
import {
  useConnectPrivateEmailMailbox,
  usePrivateEmailMailboxes,
  usePrivateEmailReviewMode,
} from '~/data-provider/Leaf/privateEmail';
import { getResponseErrorCode, getResponseStatus } from '~/utils';
import { useAuthContext, useLocalize } from '~/hooks';
import EmailReviewMode from './ReviewMode';

function AccountReviewMode({ userId, mailboxId }: { userId: string; mailboxId: string }) {
  const review = usePrivateEmailReviewMode(userId, mailboxId);
  return (
    <EmailReviewMode
      mode={review.query.data?.mode ?? null}
      busy={review.query.isLoading || review.mutation.isLoading}
      error={review.query.isError || review.mutation.isError}
      onChange={(mode) => review.mutation.mutate(mode)}
    />
  );
}

function connectionError(error: unknown): TranslationKeys {
  const code = getResponseErrorCode<string>(error);
  const status = getResponseStatus(error);
  if (status === 403 || code === 'LEAF_FEATURE_DENIED') {
    return 'com_ui_email_connection_access_denied';
  }
  if (code === 'EMAIL_CONNECT_VERIFICATION_FAILED') {
    return 'com_ui_email_connection_credentials_rejected';
  }
  if (code === 'EMAIL_LOGIN_USERNAME_INVALID') {
    return 'com_ui_email_connection_login_username_invalid';
  }
  if (code === 'EMAIL_CONNECT_IDENTITY_MISMATCH') {
    return 'com_ui_email_connection_identity_mismatch';
  }
  if (code === 'EMAIL_ADDRESS_UNAVAILABLE') {
    return 'com_ui_email_connection_address_unavailable';
  }
  if (status === 404 || status === 503 || code === 'EMAIL_CONNECT_FAILED') {
    return 'com_ui_email_connection_unavailable';
  }
  return 'com_ui_email_connection_failed';
}

function mailboxLoadError(error: unknown): TranslationKeys {
  const code = getResponseErrorCode<string>(error);
  const status = getResponseStatus(error);
  if (status === 401 || code === 'LEAF_ROLE_SCOPE_SESSION_INVALID') {
    return 'com_ui_email_session_required';
  }
  return status === 403 || code === 'LEAF_FEATURE_DENIED'
    ? 'com_ui_email_connection_access_denied'
    : 'com_ui_email_connection_unavailable';
}

export default function PrivateAccount() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const userId = user?.id;
  const mailboxes = usePrivateEmailMailboxes(userId, !!userId);
  const connect = useConnectPrivateEmailMailbox(userId);
  const [emailAddress, setEmailAddress] = useState(user?.email ?? '');
  const [password, setPassword] = useState('');
  const [authUsername, setAuthUsername] = useState('');
  const [errorKey, setErrorKey] = useState<TranslationKeys>();

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorKey(undefined);
    connect.mutate(
      {
        emailAddress: emailAddress.trim(),
        password,
        ...(authUsername.trim() ? { authUsername: authUsername.trim() } : {}),
      },
      {
        onSuccess: () => {
          setPassword('');
          setAuthUsername('');
        },
        onError: (error) => setErrorKey(connectionError(error)),
      },
    );
  };

  if (mailboxes.isLoading) {
    return <Skeleton className="h-24 w-full rounded-lg" />;
  }

  if (mailboxes.isError) {
    const accessDenied =
      getResponseStatus(mailboxes.error) === 403 ||
      getResponseErrorCode<string>(mailboxes.error) === 'LEAF_FEATURE_DENIED';
    return (
      <div className="space-y-2" role="alert">
        <p className="text-text-secondary text-sm">{localize(mailboxLoadError(mailboxes.error))}</p>
        {!accessDenied && (
          <Button type="button" variant="outline" onClick={() => void mailboxes.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <section className="space-y-4" aria-labelledby="private-email-connection-title">
      <div className="space-y-1">
        <h3
          id="private-email-connection-title"
          className="text-text-primary flex items-center gap-2 text-sm font-medium"
        >
          <Mail className="h-4 w-4" aria-hidden="true" />
          {localize('com_ui_settings_label_email_account')}
        </h3>
        <p className="text-text-secondary text-sm">{localize('com_ui_email_connection_setup')}</p>
        {mailboxes.data?.mailboxes.map((mailbox) => (
          <p className="text-text-primary text-sm" key={mailbox.id}>
            {mailbox.emailAddress} · {localize('com_ui_email_connection_active')}
          </p>
        ))}
      </div>
      <form className="max-w-md space-y-3" onSubmit={handleSubmit}>
        <div className="space-y-1.5">
          <Label htmlFor="private-email-address">
            {localize('com_ui_email_connection_address')}
          </Label>
          <Input
            id="private-email-address"
            type="email"
            autoComplete="username"
            value={emailAddress}
            onChange={(event) => setEmailAddress(event.target.value)}
            disabled={connect.isLoading}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="private-email-password">
            {localize('com_ui_email_connection_password')}
          </Label>
          <SecretInput
            id="private-email-password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={connect.isLoading}
            required
          />
        </div>
        <details className="border-border-light rounded-md border p-3">
          <summary className="text-text-primary cursor-pointer text-sm font-medium">
            {localize('com_ui_email_connection_advanced')}
          </summary>
          <div className="mt-3 space-y-1.5">
            <Label htmlFor="private-email-login-username">
              {localize('com_ui_email_connection_login_username')}
            </Label>
            <Input
              id="private-email-login-username"
              type="text"
              autoComplete="off"
              value={authUsername}
              onChange={(event) => setAuthUsername(event.target.value)}
              disabled={connect.isLoading}
            />
            <p className="text-text-secondary text-xs">
              {localize('com_ui_email_connection_login_username_hint')}
            </p>
          </div>
        </details>
        {errorKey && (
          <p className="text-text-destructive text-sm" role="alert">
            {localize(errorKey)}
          </p>
        )}
        <Button type="submit" variant="submit" disabled={connect.isLoading}>
          {connect.isLoading && <Spinner className="size-4" aria-hidden="true" />}
          {localize(
            connect.isLoading
              ? 'com_ui_email_connection_connecting'
              : 'com_ui_email_connection_connect',
          )}
        </Button>
        <p className="text-text-secondary text-xs">
          {localize('com_ui_email_connection_private_notice')}
        </p>
      </form>
      {userId &&
        mailboxes.data?.mailboxes.map((mailbox) => (
          <div key={mailbox.id} className="space-y-2">
            <p className="text-text-secondary text-sm">{mailbox.emailAddress}</p>
            <AccountReviewMode userId={userId} mailboxId={mailbox.id} />
          </div>
        ))}
    </section>
  );
}
