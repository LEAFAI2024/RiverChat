import { useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import { Alert, Button } from '@librechat/client';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';

function errorCode(error: unknown): string | undefined {
  return (error as { response?: { data?: { error_code?: string } } })?.response?.data?.error_code;
}

export default function PersonalEmailPanel({ userId }: { userId: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [username, setUsername] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [mailboxId, setMailboxId] = useState<number | null>(null);
  const [messageId, setMessageId] = useState<number | null>(null);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [blockedCode, setBlockedCode] = useState<string | null>(null);
  const mailboxesQuery = useQuery(
    [QueryKeys.personalEmailMailboxes, userId, connectionVersion],
    () => dataService.listPersonalEmailMailboxes(),
    { retry: false, cacheTime: 0, refetchOnWindowFocus: true },
  );
  const connect = useMutation(dataService.connectPersonalEmail, {
    onSuccess: async () => {
      setAppPassword('');
      setMailboxId(null);
      setMessageId(null);
      await queryClient.cancelQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
      await queryClient.cancelQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
      setConnectionVersion((version) => version + 1);
      setBlockedCode(null);
    },
  });
  const disconnect = useMutation(dataService.disconnectPersonalEmail, {
    onSuccess: async () => {
      setMailboxId(null);
      setMessageId(null);
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
      setConnectionVersion((version) => version + 1);
      setBlockedCode(null);
    },
  });
  const availableMailboxes =
    blockedCode || mailboxesQuery.isError ? [] : (mailboxesQuery.data?.mailboxes ?? []);
  const selectedMailboxId = availableMailboxes.some((item) => item.id === mailboxId)
    ? mailboxId
    : ((availableMailboxes.find((item) => item.specialRole === 'inbox') ?? availableMailboxes[0])
        ?.id ?? null);
  useEffect(() => {
    if (selectedMailboxId !== mailboxId) setMailboxId(selectedMailboxId);
  }, [mailboxId, selectedMailboxId]);
  const messages = useQuery(
    [QueryKeys.personalEmailMessages, userId, connectionVersion, selectedMailboxId],
    () => dataService.listPersonalEmailMessages(selectedMailboxId!),
    {
      enabled: !blockedCode && selectedMailboxId != null,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
  const selectedMessage = useQuery(
    [QueryKeys.personalEmailMessage, userId, connectionVersion, selectedMailboxId, messageId],
    () => dataService.getPersonalEmailMessage(selectedMailboxId!, messageId!),
    {
      enabled: !blockedCode && selectedMailboxId != null && messageId != null,
      retry: false,
      cacheTime: 0,
    },
  );

  function handleConnect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !appPassword.trim()) return;
    connect.mutate({ username: username.trim(), appPassword });
  }

  const notConnected = errorCode(mailboxesQuery.error) === 'PERSONAL_EMAIL_NOT_CONNECTED';
  const ownerBindingUnavailable =
    errorCode(mailboxesQuery.error) === 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE';
  const currentBlock = [mailboxesQuery.error, messages.error, selectedMessage.error]
    .map(errorCode)
    .find(
      (code) =>
        code === 'NEXTCLOUD_EMAIL_AUTH_FAILED' ||
        code === 'NEXTCLOUD_EMAIL_ACCESS_DENIED' ||
        code === 'EMAIL_ACCESS_DENIED' ||
        code === 'PERSONAL_EMAIL_MAILBOX_ACCESS_DENIED',
    );
  useEffect(() => {
    if (currentBlock) setBlockedCode(currentBlock);
  }, [currentBlock]);
  const accountNeedsReconnect = Boolean(blockedCode || currentBlock);
  const connectionWarning =
    (blockedCode || currentBlock) === 'NEXTCLOUD_EMAIL_AUTH_FAILED'
      ? 'com_ui_personal_email_auth_failed'
      : 'com_ui_personal_email_access_denied';
  let connectErrorKey: TranslationKeys = 'com_ui_personal_email_connect_failed';
  if (errorCode(connect.error) === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
    connectErrorKey = 'com_ui_personal_email_auth_failed';
  } else if (errorCode(connect.error) === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
    connectErrorKey = 'com_ui_personal_email_access_denied';
  } else if (errorCode(connect.error) === 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED') {
    connectErrorKey = 'com_ui_personal_email_account_selection_required';
  }

  return (
    <section className="border-border-medium flex min-h-0 flex-1 flex-col gap-2 rounded-lg border p-2 sm:gap-3 sm:p-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{localize('com_ui_personal_email_title')}</h2>
          <p className="text-text-secondary text-sm">{localize('com_ui_personal_email_scope')}</p>
        </div>
        {(ownerBindingUnavailable ||
          accountNeedsReconnect ||
          (!mailboxesQuery.isError && mailboxesQuery.data?.emailAddress)) && (
          <div className="flex items-center gap-3">
            {!accountNeedsReconnect && !ownerBindingUnavailable && (
              <span className="text-text-secondary text-sm">
                {mailboxesQuery.data?.emailAddress}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={disconnect.isLoading || connect.isLoading}
              onClick={() => disconnect.mutate()}
            >
              {localize('com_ui_personal_email_disconnect')}
            </Button>
          </div>
        )}
      </header>

      {(notConnected || accountNeedsReconnect || connect.isError) && (
        <form className="grid max-w-2xl gap-3" onSubmit={(event) => void handleConnect(event)}>
          {accountNeedsReconnect && <Alert variant="warning">{localize(connectionWarning)}</Alert>}
          {connect.isError && <Alert variant="error">{localize(connectErrorKey)}</Alert>}
          <label className="grid gap-1 text-sm">
            <span>{localize('com_ui_personal_email_username')}</span>
            <input
              autoComplete="username"
              className="border-border-medium bg-surface-primary rounded-md border px-3 py-2"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span>{localize('com_ui_personal_email_app_password')}</span>
            <input
              autoComplete="new-password"
              type="password"
              className="border-border-medium bg-surface-primary rounded-md border px-3 py-2"
              value={appPassword}
              onChange={(event) => setAppPassword(event.target.value)}
              required
            />
          </label>
          <div>
            <Button
              type="submit"
              disabled={
                connect.isLoading || disconnect.isLoading || !username.trim() || !appPassword.trim()
              }
            >
              {connect.isLoading
                ? localize('com_ui_personal_email_connecting')
                : localize('com_ui_personal_email_connect')}
            </Button>
          </div>
        </form>
      )}

      {mailboxesQuery.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {mailboxesQuery.isError && !notConnected && !accountNeedsReconnect && (
        <Alert variant="error">
          {localize(
            errorCode(mailboxesQuery.error) === 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE'
              ? 'com_ui_personal_email_owner_binding_unavailable'
              : 'com_ui_personal_email_mailboxes_failed',
          )}
          <Button variant="outline" size="sm" onClick={() => void mailboxesQuery.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </Alert>
      )}
      {disconnect.isError && (
        <Alert variant="error">{localize('com_ui_personal_email_disconnect_failed')}</Alert>
      )}
      {disconnect.isSuccess && (
        <p role="status">{localize('com_ui_personal_email_disconnected')}</p>
      )}
      {mailboxesQuery.data && !mailboxesQuery.isError && !accountNeedsReconnect && (
        <div className="grid min-h-0 flex-1 gap-2 md:grid-cols-[minmax(14rem,0.8fr)_minmax(0,1.2fr)]">
          <section
            aria-label={localize('com_ui_personal_email_messages')}
            className="border-border-medium min-h-0 overflow-y-auto rounded-lg border"
          >
            <label className="border-border-light flex items-center gap-2 border-b px-3 py-2">
              <span className="sr-only">{localize('com_ui_personal_email_folder')}</span>
              <select
                className="bg-surface-primary min-w-0 flex-1"
                value={selectedMailboxId ?? ''}
                onChange={(event) => {
                  setMailboxId(Number(event.target.value));
                  setMessageId(null);
                }}
              >
                {availableMailboxes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {selectedMailboxId == null && (
              <p className="text-text-secondary p-4">
                {localize('com_ui_personal_email_no_folders')}
              </p>
            )}
            {selectedMailboxId != null && messages.isLoading && (
              <p role="status" className="p-3">
                {localize('com_ui_loading')}
              </p>
            )}
            {selectedMailboxId != null && messages.isError && (
              <Alert variant="error" className="m-3">
                {localize('com_ui_personal_email_messages_failed')}
              </Alert>
            )}
            {selectedMailboxId != null &&
              !messages.isLoading &&
              !messages.isError &&
              messages.data?.messages.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="border-border-light hover:bg-surface-hover block w-full border-b px-3 py-2 text-left"
                  aria-pressed={messageId === item.id}
                  onClick={() => setMessageId(item.id)}
                >
                  <span className="block truncate font-medium">
                    {item.subject || localize('com_ui_nextcloud_email_no_subject')}
                  </span>
                  <span className="text-text-secondary mt-1 block truncate text-sm">
                    {item.from[0]?.label ?? item.from[0]?.email ?? ''}
                  </span>
                  {item.preview && (
                    <span className="text-text-secondary mt-1 block truncate text-xs">
                      {item.preview}
                    </span>
                  )}
                </button>
              ))}
            {selectedMailboxId != null &&
              !messages.isLoading &&
              !messages.isError &&
              messages.data?.messages.length === 0 && (
                <p className="text-text-secondary p-4">
                  {localize('com_ui_nextcloud_email_inbox_empty')}
                </p>
              )}
          </section>
          <section
            aria-label={localize('com_ui_nextcloud_email_message')}
            className="border-border-medium min-h-0 overflow-y-auto rounded-lg border p-3"
          >
            {messageId != null && selectedMessage.isLoading && (
              <p role="status">{localize('com_ui_loading')}</p>
            )}
            {selectedMessage.isError && (
              <Alert variant="error">{localize('com_ui_personal_email_message_failed')}</Alert>
            )}
            {!selectedMessage.isLoading && !selectedMessage.isError && selectedMessage.data && (
              <div
                className="prose prose-sm max-w-none break-words"
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(selectedMessage.data.html, {
                    FORBID_TAGS: [
                      'audio',
                      'embed',
                      'form',
                      'iframe',
                      'img',
                      'object',
                      'svg',
                      'style',
                      'video',
                    ],
                    FORBID_ATTR: ['background', 'src', 'srcset', 'style'],
                  }),
                }}
              />
            )}
            {messageId == null && (
              <p className="text-text-secondary">
                {localize('com_ui_nextcloud_email_select_message')}
              </p>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
