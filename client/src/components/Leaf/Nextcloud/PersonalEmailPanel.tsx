import { useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import { Alert, Button } from '@librechat/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, PERSONAL_EMAIL_BINDING_CHANNEL, dataService } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

function errorCode(error: unknown): string | undefined {
  return (error as { response?: { data?: { error_code?: string } } })?.response?.data?.error_code;
}

export default function PersonalEmailPanel({ userId }: { userId: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [mailboxId, setMailboxId] = useState<number | null>(null);
  const [messageId, setMessageId] = useState<number | null>(null);
  const [blockedCode, setBlockedCode] = useState<string | null>(null);
  const [crossTabUnavailable, setCrossTabUnavailable] = useState(false);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') {
      setCrossTabUnavailable(true);
      return;
    }
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(PERSONAL_EMAIL_BINDING_CHANNEL);
    } catch {
      setCrossTabUnavailable(true);
      return;
    }
    channel.onmessage = (event) => {
      if (event.data !== 'changed') return;
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
      queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
      setMailboxId(null);
      setMessageId(null);
      setBlockedCode(null);
      void queryClient.resetQueries({ queryKey: [QueryKeys.personalEmailMailboxes, userId] });
    };
    return () => channel.close();
  }, [queryClient, userId]);
  const mailboxesQuery = useQuery(
    [QueryKeys.personalEmailMailboxes, userId],
    () => dataService.listPersonalEmailMailboxes(),
    { retry: false, cacheTime: 0, refetchOnWindowFocus: true },
  );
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
    [QueryKeys.personalEmailMessages, userId, selectedMailboxId],
    () => dataService.listPersonalEmailMessages(selectedMailboxId!),
    {
      enabled: !blockedCode && selectedMailboxId != null,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
  const selectedMessage = useQuery(
    [QueryKeys.personalEmailMessage, userId, selectedMailboxId, messageId],
    () => dataService.getPersonalEmailMessage(selectedMailboxId!, messageId!),
    {
      enabled: !blockedCode && selectedMailboxId != null && messageId != null,
      retry: false,
      cacheTime: 0,
    },
  );

  const accountSelectionRequired = errorCode(mailboxesQuery.error) === 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED';
  const currentBlock = [mailboxesQuery.error, messages.error, selectedMessage.error]
    .map(errorCode)
    .find(
      (code) =>
        code === 'PERSONAL_EMAIL_NOT_CONNECTED' ||
        code === 'NEXTCLOUD_EMAIL_AUTH_FAILED' ||
        code === 'NEXTCLOUD_EMAIL_ACCESS_DENIED' ||
        code === 'PERSONAL_EMAIL_OWNER_MISMATCH' ||
        code === 'EMAIL_ACCESS_DENIED' ||
        code === 'PERSONAL_EMAIL_MAILBOX_ACCESS_DENIED',
    );
  useEffect(() => {
    if (!currentBlock) return;
    setBlockedCode(currentBlock);
    queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
    queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
    setMailboxId(null);
    setMessageId(null);
  }, [currentBlock, queryClient, userId]);
  const notConnected = (blockedCode || currentBlock) === 'PERSONAL_EMAIL_NOT_CONNECTED';
  const accountNeedsReconnect = Boolean(blockedCode || currentBlock) && !notConnected;
  const connectionWarning =
    (blockedCode || currentBlock) === 'NEXTCLOUD_EMAIL_AUTH_FAILED'
      ? 'com_ui_personal_email_auth_failed'
      : 'com_ui_personal_email_access_denied';

  function retry() {
    queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessages, userId] });
    queryClient.removeQueries({ queryKey: [QueryKeys.personalEmailMessage, userId] });
    setMessageId(null);
    setMailboxId(null);
    setBlockedCode(null);
    void queryClient.resetQueries({ queryKey: [QueryKeys.personalEmailMailboxes, userId] });
  }

  return (
    <section className="border-border-medium flex min-h-0 flex-1 flex-col gap-2 rounded-lg border p-2 sm:gap-3 sm:p-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{localize('com_ui_personal_email_title')}</h2>
          <p className="text-text-secondary text-sm">{localize('com_ui_personal_email_scope')}</p>
        </div>
        {!notConnected && !accountNeedsReconnect && !mailboxesQuery.isError && mailboxesQuery.data?.emailAddress && (
          <span className="text-text-secondary text-sm">{mailboxesQuery.data.emailAddress}</span>
        )}
      </header>

      {crossTabUnavailable && <p className="text-text-secondary text-sm">{localize('com_ui_personal_email_refresh_other_tab')}</p>}

      {notConnected && (
        <Alert variant="warning">
          {localize('com_ui_personal_email_admin_required')}
          <Button variant="outline" size="sm" onClick={retry}>{localize('com_ui_retry')}</Button>
        </Alert>
      )}
      {accountNeedsReconnect && (
        <Alert variant="warning">
          {localize(connectionWarning)}
          <Button variant="outline" size="sm" onClick={retry}>{localize('com_ui_retry')}</Button>
        </Alert>
      )}

      {mailboxesQuery.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {mailboxesQuery.isError && !notConnected && !accountNeedsReconnect && (
        <Alert variant="error">
          {localize(accountSelectionRequired ? 'com_ui_personal_email_account_selection_required' : 'com_ui_personal_email_mailboxes_failed')}
          <Button variant="outline" size="sm" onClick={retry}>
            {localize('com_ui_retry')}
          </Button>
        </Alert>
      )}
      {mailboxesQuery.data && !mailboxesQuery.isError && !notConnected && !accountNeedsReconnect && (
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
                <Button variant="outline" size="sm" onClick={() => void messages.refetch()}>{localize('com_ui_retry')}</Button>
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
              <Alert variant="error">{localize('com_ui_personal_email_message_failed')}<Button variant="outline" size="sm" onClick={() => void selectedMessage.refetch()}>{localize('com_ui_retry')}</Button></Alert>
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
