import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@librechat/client';
import {
  QueryKeys,
  canSearchPrivateEmail,
  listPrivateEmailSearchMailboxes,
  listPrivateEmailSearchFolders,
  searchPrivateEmail,
} from 'librechat-data-provider';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '../../../../data-provider/Leaf/session';
import useDebounce from '../../../../hooks/Input/useDebounce';
import useLocalize from '../../../../hooks/useLocalize';

const options = { cacheTime: 0, retry: false, refetchOnWindowFocus: false };

export default function EmailSearch({ userId }: { userId: string }) {
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const localize = useLocalize();
  if (!isLeafSessionCurrent({ accountId: userId, generation })) {
    return <p className="p-4 text-sm">{localize('com_ui_leaf_session_locked')}</p>;
  }
  return <MailboxSearch key={`${userId}:${generation}`} userId={userId} generation={generation} />;
}

function MailboxSearch({ userId, generation }: { userId: string; generation: number }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [mailboxChoice, setMailboxChoice] = useState('');
  const [folderChoice, setFolderChoice] = useState('');
  const [query, setQuery] = useState('');
  const rootKey = QueryKeys.leafPrivateEmailSearch;
  const key = [rootKey, userId, generation];
  useEffect(() => {
    const scope = [rootKey, userId, generation];
    return subscribeLeafSession(() => queryClient.removeQueries(scope));
  }, [queryClient, rootKey, userId, generation]);

  const guarded = async <T,>(read: () => Promise<T>) => {
    const assertCurrent = () => {
      if (!isLeafSessionCurrent({ accountId: userId, generation })) {
        throw new Error('EMAIL_SESSION_RETIRED');
      }
    };
    assertCurrent();
    const result = await read();
    assertCurrent();
    return result;
  };
  const mailboxes = useQuery(
    [...key, 'mailboxes'],
    ({ signal }) => guarded(() => listPrivateEmailSearchMailboxes(signal)),
    options,
  );
  const mailbox = mailboxes.isError
    ? undefined
    : (mailboxes.data?.find((entry) => entry.id === mailboxChoice) ??
      (mailboxes.data?.length === 1 ? mailboxes.data[0] : undefined));
  const folders = useQuery(
    [...key, 'folders', mailbox?.id, mailbox?.revision],
    ({ signal }) => {
      if (!mailbox) throw new Error('EMAIL_MAILBOX_SELECTION_REQUIRED');
      return guarded(() => listPrivateEmailSearchFolders(mailbox.id, signal));
    },
    { ...options, enabled: !!mailbox },
  );
  const folder = folders.isError
    ? undefined
    : (folders.data?.find((entry) => entry === folderChoice) ??
      (folders.data?.length === 1 ? folders.data[0] : undefined));
  const term = query.trim();
  const debounced = useDebounce(term, 300);
  const validTerm = canSearchPrivateEmail(term);
  const ready = !!mailbox && !!folder && validTerm && term === debounced;
  const results = useQuery(
    [...key, 'results', mailbox?.id, mailbox?.revision, folder, debounced],
    ({ signal }) => {
      if (!mailbox || !folder || !ready) throw new Error('EMAIL_SEARCH_SCOPE_INVALID');
      return guarded(() => searchPrivateEmail(mailbox.id, folder, debounced, signal));
    },
    { ...options, enabled: ready },
  );
  const failed = [mailboxes, folders, ...(ready ? [results] : [])].find((read) => read.isError);
  const mailboxLabel = localize('com_ui_leaf_search_email_mailbox');
  const folderLabel = localize('com_ui_leaf_search_email_folder');

  return (
    <div className="space-y-3 p-3 text-sm">
      <p className="text-text-secondary">{localize('com_ui_leaf_search_email_read_only')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Select
          value={mailbox?.id ?? ''}
          disabled={mailboxes.isError || !mailboxes.data?.length}
          onValueChange={(value) => {
            setMailboxChoice(value);
            setFolderChoice('');
          }}
        >
          <SelectTrigger aria-label={mailboxLabel} className="min-w-0">
            <SelectValue placeholder={mailboxLabel} />
          </SelectTrigger>
          <SelectContent>
            {mailboxes.data?.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.emailAddress}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={folder ?? ''}
          disabled={folders.isError || !folders.data?.length}
          onValueChange={setFolderChoice}
        >
          <SelectTrigger aria-label={folderLabel} className="min-w-0">
            <SelectValue placeholder={folderLabel} />
          </SelectTrigger>
          <SelectContent>
            {folders.data?.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {entry}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Input
        role="searchbox"
        aria-label={localize('com_ui_leaf_search_email_placeholder')}
        placeholder={localize('com_ui_leaf_search_email_placeholder')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {term && !validTerm && (
        <p role="alert">{localize('com_ui_leaf_search_email_invalid_query')}</p>
      )}
      {failed && (
        <div className="space-y-2" role="alert">
          <p>{localize('com_ui_leaf_search_failed')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void failed.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {(mailboxes.isFetching ||
        (!!mailbox && folders.isFetching) ||
        (ready && results.isFetching)) && <p>{localize('com_ui_loading')}</p>}
      {!failed && (mailboxes.data?.length === 0 || folders.data?.length === 0) && (
        <p>{localize('com_ui_leaf_search_email_empty_scope')}</p>
      )}
      {ready && !failed && !results.isFetching && results.data && (
        <>
          {results.data.messages.length === 0 && <p>{localize('com_ui_leaf_search_no_results')}</p>}
          {results.data.truncated && <p>{localize('com_ui_leaf_search_email_truncated')}</p>}
          <ul className="divide-border-light divide-y">
            {results.data.messages.map((message) => (
              <li key={message.uid} className="min-w-0 py-2">
                <p className="font-medium break-words">
                  {message.subject || localize('com_ui_leaf_search_email_no_subject')}
                </p>
                <p className="text-text-secondary break-words">
                  {[message.from, message.date].filter(Boolean).join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
