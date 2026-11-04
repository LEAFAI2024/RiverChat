import { useEffect, useMemo, useState } from 'react';
import { Button } from '@librechat/client';
import type { PrivateEmailMailboxSummary, PrivateEmailReadData } from 'librechat-data-provider';
import { usePrivateEmailRead } from '~/data-provider/Leaf/privateEmail';
import { useLocalize } from '~/hooks';

type Props = {
  userId: string;
  mailboxes: PrivateEmailMailboxSummary[];
};

function isFolders(data: PrivateEmailReadData | undefined): data is { folders: string[] } {
  return data !== undefined && 'folders' in data;
}

function isMessages(
  data: PrivateEmailReadData | undefined,
): data is Extract<PrivateEmailReadData, { messages: unknown[] }> {
  return data !== undefined && 'messages' in data;
}

function isMessage(
  data: PrivateEmailReadData | undefined,
): data is Extract<PrivateEmailReadData, { message: unknown }> {
  return data !== undefined && 'message' in data;
}

export default function PrivateInbox({ userId, mailboxes }: Props) {
  const localize = useLocalize();
  const [selectedMailboxId, setSelectedMailboxId] = useState<string>();
  const [folder, setFolder] = useState<string>();
  const [messageUid, setMessageUid] = useState<string>();
  const mailbox = mailboxes.find((item) => item.id === selectedMailboxId) ?? mailboxes[0];
  const mailboxId = mailbox?.id;
  const emailAddress = mailbox?.emailAddress ?? '';
  const folders = usePrivateEmailRead(userId, mailboxId, { operation: 'folders' });
  const foldersData = useMemo(
    () => (isFolders(folders.data?.data) ? folders.data.data.folders : []),
    [folders.data?.data],
  );
  const currentFolder = folder && foldersData.includes(folder) ? folder : undefined;
  const messages = usePrivateEmailRead(
    userId,
    mailboxId,
    currentFolder ? { operation: 'list', folder: currentFolder } : undefined,
    !!currentFolder,
  );
  const messageList = isMessages(messages.data?.data) ? messages.data.data.messages : [];
  const currentUid =
    messageUid && messageList.some((message) => message.uid === messageUid)
      ? messageUid
      : undefined;
  const detail = usePrivateEmailRead(
    userId,
    mailboxId,
    currentFolder && currentUid
      ? { operation: 'read', folder: currentFolder, uid: currentUid }
      : undefined,
    !!currentFolder && !!currentUid,
  );
  const message = isMessage(detail.data?.data) ? detail.data.data : undefined;

  useEffect(() => {
    setFolder(undefined);
    setMessageUid(undefined);
  }, [mailboxId]);

  useEffect(() => {
    if (foldersData.length === 0) return;
    if (!folder || !foldersData.includes(folder)) {
      setFolder(foldersData.find((item) => item.toUpperCase() === 'INBOX') ?? foldersData[0]);
    }
  }, [folder, foldersData]);

  useEffect(() => {
    setMessageUid(undefined);
  }, [currentFolder]);

  const renderMessageList = () => {
    if (folders.isLoading) {
      return (
        <p className="text-text-secondary p-4 text-sm" role="status">
          {localize('com_ui_email_loading_folders')}
        </p>
      );
    }
    if (folders.isError) {
      return (
        <p className="text-text-destructive p-4 text-sm" role="alert">
          {localize('com_ui_email_read_failed')}
        </p>
      );
    }
    if (foldersData.length === 0) {
      return (
        <p className="text-text-secondary p-4 text-sm">{localize('com_ui_email_no_folders')}</p>
      );
    }
    if (messages.isLoading) {
      return (
        <p className="text-text-secondary p-4 text-sm" role="status">
          {localize('com_ui_email_loading_messages')}
        </p>
      );
    }
    if (messages.isError) {
      return (
        <p className="text-text-destructive p-4 text-sm" role="alert">
          {localize('com_ui_email_read_failed')}
        </p>
      );
    }
    if (messageList.length === 0) {
      return (
        <p className="text-text-secondary p-4 text-sm">{localize('com_ui_email_no_messages')}</p>
      );
    }
    return (
      <ul>
        {messageList.map((item) => (
          <li key={item.uid} className="border-border-light border-b">
            <button
              type="button"
              className={`hover:bg-surface-hover w-full px-4 py-3 text-left ${currentUid === item.uid ? 'bg-surface-hover' : ''}`}
              aria-pressed={currentUid === item.uid}
              onClick={() => setMessageUid(item.uid)}
            >
              <span className="text-text-primary block truncate text-sm font-medium">
                {item.subject || localize('com_ui_email_no_subject')}
              </span>
              <span className="text-text-secondary mt-1 block truncate text-xs">{item.from}</span>
              <span className="text-text-secondary mt-1 block text-xs">{item.date}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  };

  const renderMessageDetail = () => {
    if (!currentUid) {
      return (
        <p className="text-text-secondary text-sm">{localize('com_ui_email_select_message')}</p>
      );
    }
    if (detail.isLoading) {
      return (
        <p className="text-text-secondary text-sm" role="status">
          {localize('com_ui_email_loading_message')}
        </p>
      );
    }
    if (detail.isError || !message) {
      return (
        <p className="text-text-destructive text-sm" role="alert">
          {localize('com_ui_email_read_failed')}
        </p>
      );
    }
    return (
      <div className="space-y-4">
        <header className="space-y-1">
          <h2 className="text-text-primary text-lg font-semibold">
            {message.message.subject || localize('com_ui_email_no_subject')}
          </h2>
          <p className="text-text-secondary text-sm">{message.message.from}</p>
          <p className="text-text-secondary text-xs">{message.message.date}</p>
        </header>
        {message.bodyUnavailable ? (
          <p className="text-text-secondary text-sm">{localize('com_ui_email_body_unavailable')}</p>
        ) : (
          <pre className="text-text-primary font-sans text-sm break-words whitespace-pre-wrap">
            {message.body}
          </pre>
        )}
        {message.bodyTruncated && (
          <p className="text-text-secondary text-xs">{localize('com_ui_email_body_truncated')}</p>
        )}
        {message.attachments.length > 0 && (
          <ul aria-label={localize('com_ui_email_attachments')} className="space-y-1">
            {message.attachments.map((attachment, index) => (
              <li key={`${attachment.filename}-${index}`} className="text-text-secondary text-xs">
                {attachment.filename}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={localize('com_ui_email_title')}>
      <div className="border-border-light flex shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2">
        <span className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium">
          {emailAddress}
        </span>
        {mailboxes.length > 1 && (
          <select
            aria-label={localize('com_ui_email_account')}
            className="border-border-medium bg-surface-primary text-text-primary h-9 max-w-56 rounded-md border px-2 text-sm"
            value={mailboxId ?? ''}
            onChange={(event) => setSelectedMailboxId(event.target.value)}
          >
            {mailboxes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.emailAddress}
              </option>
            ))}
          </select>
        )}
        {foldersData.length > 0 && (
          <select
            aria-label={localize('com_ui_email_folder')}
            className="border-border-medium bg-surface-primary text-text-primary h-9 max-w-56 rounded-md border px-2 text-sm"
            value={currentFolder ?? ''}
            onChange={(event) => setFolder(event.target.value)}
          >
            {foldersData.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void folders.refetch();
            if (currentFolder) void messages.refetch();
          }}
        >
          {localize('com_ui_email_refresh')}
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(16rem,24rem)_minmax(0,1fr)]">
        <div className="border-border-light min-h-0 overflow-y-auto border-b md:border-r md:border-b-0">
          {renderMessageList()}
        </div>
        <article className="min-h-0 overflow-y-auto p-4" aria-live="polite">
          {renderMessageDetail()}
        </article>
      </div>
    </section>
  );
}
