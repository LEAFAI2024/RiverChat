import { useId, useMemo, useRef, useState } from 'react';
import { Search, UserRound, ListTodo, MessageCircle, X } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
} from '@librechat/client';
import type { SelectedReference } from '../../Selection/work';
import { useWhatsAppAccounts, useWhatsAppChats } from '../../../../data-provider/Leaf/whatsapp';
import { useCommunityContacts } from '../../../../data-provider/Leaf/communityContacts';
import { MAX_WHATSAPP_REPLY_RECIPIENTS, referenceKey } from '../../Selection/work';
import { useOptionalLeafLifecycle } from '../../../../data-provider/Leaf/provider';
import { useLeafConversationRoom } from '../../../../data-provider/Leaf/hooks';
import { currentContext } from '../../../../data-provider/Leaf/context';
import { useLeafWorkTasks } from '../../../../data-provider/Leaf/work';
import { MAX_SELECTED_REFERENCES } from '../../Selection/context';
import { useAuthContext } from '../../../../hooks/AuthContext';
import { useWorkSelection } from '../../Selection/context';
import useLocalize from '../../../../hooks/useLocalize';

type Tab = 'contacts' | 'tasks' | 'whatsapp';

export default function SearchAndAttachDialog({
  open,
  onOpenChange,
  conversationId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId?: string;
}) {
  const localize = useLocalize();
  const searchId = useId().replace(/:/g, '');
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  const accountId = lifecycle?.accountId ?? '';
  const context = lifecycle?.context.data;
  const persisted = !!conversationId && conversationId !== 'new';
  const roomQuery = useLeafConversationRoom(
    accountId,
    conversationId,
    open && !!context && !lifecycle?.context.locked,
  );
  let room = context?.room;
  if (persisted) {
    room = roomQuery.error ? null : (roomQuery.data ?? null);
  }
  const view = context ? currentContext({ ...context, room: room ?? null }) : null;
  const groupId =
    view?.room?.state === 'READY' && view.room.type === 'single'
      ? view.room.groupIds[0]
      : undefined;
  const [tab, setTab] = useState<Tab>('contacts');
  const [query, setQuery] = useState('');
  const [selectionError, setSelectionError] = useState<
    'scope' | 'whatsapp_limit' | 'selection_limit' | 'editor_blocked' | 'unavailable' | null
  >(null);
  const selection = useWorkSelection();
  const tabButtons = useRef<Record<Tab, HTMLButtonElement | null>>({
    contacts: null,
    tasks: null,
    whatsapp: null,
  });
  const changeOpen = (next: boolean) => {
    if (!next) setSelectionError(null);
    onOpenChange(next);
  };

  const choose = (reference: SelectedReference) => {
    if (!selection) {
      setSelectionError('unavailable');
      return;
    }
    const references = selection?.references ?? [];
    const isSelected = references.some((item) => referenceKey(item) === referenceKey(reference));
    const existingWork = references.find((item) => item.kind !== 'whatsapp_chat');
    const existingChat = references.find((item) => item.kind === 'whatsapp_chat');
    if (
      isSelected &&
      selection.activeEditorKey === referenceKey(reference) &&
      selection.editorDirty
    ) {
      setSelectionError('editor_blocked');
      return;
    }
    if (
      (reference.kind !== 'whatsapp_chat' &&
        existingWork &&
        existingWork.groupId !== reference.groupId) ||
      (reference.kind === 'whatsapp_chat' &&
        existingChat?.kind === 'whatsapp_chat' &&
        existingChat.accountId !== reference.accountId)
    ) {
      setSelectionError('scope');
      return;
    }
    if (!isSelected && references.length >= MAX_SELECTED_REFERENCES) {
      setSelectionError('selection_limit');
      return;
    }
    if (
      !isSelected &&
      reference.kind === 'whatsapp_chat' &&
      references.filter((item) => item.kind === 'whatsapp_chat').length >=
        MAX_WHATSAPP_REPLY_RECIPIENTS
    ) {
      setSelectionError('whatsapp_limit');
      return;
    }
    selection.toggle(reference);
    changeOpen(false);
  };
  let selectionErrorMessage: string | undefined;
  switch (selectionError) {
    case 'scope':
      selectionErrorMessage = localize('com_ui_leaf_search_scope_conflict');
      break;
    case 'whatsapp_limit':
      selectionErrorMessage = localize('com_ui_leaf_whatsapp_recipient_limit', {
        count: MAX_WHATSAPP_REPLY_RECIPIENTS,
      });
      break;
    case 'selection_limit':
      selectionErrorMessage = localize('com_ui_leaf_search_selection_limit', {
        count: MAX_SELECTED_REFERENCES,
      });
      break;
    case 'editor_blocked':
      selectionErrorMessage = localize('com_ui_leaf_work_editor_switch_blocked');
      break;
    case 'unavailable':
      selectionErrorMessage = localize('com_ui_leaf_search_selection_unavailable');
      break;
  }
  const tabs: { id: Tab; label: string; Icon: typeof UserRound }[] = [
    { id: 'contacts', label: localize('com_ui_leaf_search_contacts'), Icon: UserRound },
    { id: 'tasks', label: localize('com_ui_leaf_search_tasks'), Icon: ListTodo },
    { id: 'whatsapp', label: localize('com_ui_leaf_search_whatsapp'), Icon: MessageCircle },
  ];

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="max-w-xl" aria-describedby={undefined}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <DialogTitle>{localize('com_ui_leaf_search_attach')}</DialogTitle>
            <DialogDescription className="mt-1 text-sm">
              {localize('com_ui_leaf_search_description')}
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={localize('com_ui_close')}
            onClick={() => changeOpen(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <div
          className="flex gap-1 border-b"
          role="tablist"
          aria-label={localize('com_ui_leaf_search_attach')}
        >
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              id={`${searchId}-tab-${id}`}
              ref={(element) => {
                tabButtons.current[id] = element;
              }}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls={`${searchId}-results`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(event) => {
                const currentIndex = tabs.findIndex((entry) => entry.id === tab);
                let nextIndex: number | undefined;
                if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
                if (event.key === 'ArrowLeft')
                  nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
                if (event.key === 'Home') nextIndex = 0;
                if (event.key === 'End') nextIndex = tabs.length - 1;
                if (nextIndex === undefined) return;
                event.preventDefault();
                const nextTab = tabs[nextIndex].id;
                setTab(nextTab);
                tabButtons.current[nextTab]?.focus();
              }}
              className={`flex items-center gap-2 border-b-2 px-3 py-2 text-sm ${tab === id ? 'border-text-primary text-text-primary' : 'text-text-secondary border-transparent'}`}
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <div className="border-border-medium flex items-center gap-2 rounded-lg border px-3">
          <Search className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
          <Input
            role="searchbox"
            aria-label={localize('com_ui_leaf_search_placeholder')}
            placeholder={localize('com_ui_leaf_search_placeholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div
          id={`${searchId}-results`}
          role="tabpanel"
          aria-labelledby={`${searchId}-tab-${tab}`}
          className="max-h-[min(50vh,28rem)] min-h-24 overflow-y-auto"
          aria-live="polite"
        >
          {selectionErrorMessage && (
            <p role="alert" className="text-text-secondary px-3 pt-2 text-sm">
              {selectionErrorMessage}
            </p>
          )}
          {(() => {
            if (query.trim().length < 2) {
              return (
                <p className="text-text-secondary p-4 text-sm">
                  {localize('com_ui_leaf_search_minimum')}
                </p>
              );
            }
            if (tab === 'contacts') {
              return (
                <ContactResults
                  userId={user?.id ?? ''}
                  groupId={groupId}
                  query={query}
                  onChoose={choose}
                />
              );
            }
            if (tab === 'tasks') {
              return (
                <TaskResults
                  key={`${groupId ?? ''}:${query}`}
                  userId={accountId}
                  groupId={groupId}
                  query={query}
                  onChoose={choose}
                />
              );
            }
            return <WhatsAppResults userId={user?.id ?? ''} query={query} onChoose={choose} />;
          })()}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ContactResults({
  userId,
  groupId,
  query,
  onChoose,
}: {
  userId: string;
  groupId?: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
}) {
  const localize = useLocalize();
  const contacts = useCommunityContacts(userId, groupId ?? '');
  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(
    () =>
      (contacts.data?.items ?? []).filter((contact) =>
        [
          contact.legalName,
          contact.email,
          contact.phone,
          ...contact.roles.map((role) => role.name),
        ].some((value) => value?.toLocaleLowerCase().includes(term)),
      ),
    [contacts.data?.items, term],
  );
  if (!groupId)
    return (
      <p className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_group_required')}
      </p>
    );
  if (contacts.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (contacts.isSyncing)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_contacts_community_syncing')}
      </p>
    );
  if (contacts.syncError)
    return (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm">
          {localize('com_ui_contacts_community_sync_error')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={contacts.isSyncing}
          onClick={contacts.startSync}
        >
          {localize('com_ui_contacts_community_sync')}
        </Button>
      </div>
    );
  if (contacts.missing)
    return (
      <div className="space-y-2 p-4">
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_contacts_community_missing')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={contacts.isSyncing}
          onClick={contacts.startSync}
        >
          {localize(
            contacts.isSyncing
              ? 'com_ui_contacts_community_syncing'
              : 'com_ui_contacts_community_sync',
          )}
        </Button>
      </div>
    );
  if (contacts.error)
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  if (!matches.length)
    return (
      <p role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
      </p>
    );
  return (
    <>
      <p className="text-text-secondary px-3 py-2 text-xs">
        {localize('com_ui_contacts_community_bounded')} {contacts.data?.sourceLimit}
      </p>
      <ul className="divide-y">
        {matches.map((contact) => {
          const name = contact.legalName ?? localize('com_ui_leaf_work_type_group_user');
          const reference: SelectedReference = {
            kind: 'group_user',
            groupId: contact.groupId,
            id: Number(contact.leafUserId),
            sourceId: contact.leafUserId,
            label: name,
          };
          return (
            <li key={contact.leafUserId}>
              <button
                type="button"
                className="hover:bg-surface-hover w-full rounded px-3 py-2 text-left"
                onClick={() => onChoose(reference)}
              >
                <span className="block font-medium">{name}</span>
                <span className="text-text-secondary block text-xs">
                  {[contact.email, contact.phone, contact.roles.map((role) => role.name).join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function TaskResults({
  userId,
  groupId,
  query,
  onChoose,
}: {
  userId: string;
  groupId?: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
}) {
  const localize = useLocalize();
  const [offset, setOffset] = useState(0);
  const tasks = useLeafWorkTasks(userId, groupId, query.trim(), offset);
  if (!groupId)
    return (
      <p className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_group_required')}
      </p>
    );
  if (tasks.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (tasks.error)
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  const rows = tasks.data?.tasks ?? [];
  if (!rows.length)
    return (
      <p role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
      </p>
    );
  return (
    <>
      <ul className="divide-y">
        {rows.map((task) => (
          <li key={task.capture_id}>
            <button
              type="button"
              className="hover:bg-surface-hover w-full rounded px-3 py-2 text-left"
              onClick={() =>
                onChoose({
                  kind: 'task',
                  groupId: task.group_id,
                  id: task.task_id,
                  sourceId: task.capture_id,
                  label:
                    task.name?.trim() ||
                    localize('com_ui_leaf_work_task_id', { id: String(task.task_id) }),
                })
              }
            >
              <span className="block font-medium">
                {task.name || localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
              </span>
              <span className="text-text-secondary block text-xs">
                #{task.task_id}
                {task.status ? ` · ${task.status}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between border-t p-2 text-sm">
        <Button
          variant="outline"
          size="sm"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 25))}
        >
          {localize('com_ui_previous')}
        </Button>
        <span className="text-text-secondary">
          {offset + 1}–{offset + rows.length}
          {tasks.data?.page.total ? ` / ${tasks.data.page.total}` : ''}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={!tasks.data?.page.hasMore}
          onClick={() => setOffset(offset + 25)}
        >
          {localize('com_ui_next')}
        </Button>
      </div>
    </>
  );
}

function WhatsAppResults({
  userId,
  query,
  onChoose,
}: {
  userId: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
}) {
  const localize = useLocalize();
  const accounts = useWhatsAppAccounts(userId);
  const personalAccounts =
    accounts.data?.accounts.filter((account) => account.kind === 'personal') ?? [];
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const accountId =
    personalAccounts.find((account) => account.id === selectedAccountId)?.id ||
    personalAccounts.find((account) => account.id === accounts.data?.preferredAccountId)?.id ||
    personalAccounts[0]?.id ||
    '';
  const chats = useWhatsAppChats(userId, accountId, false, query.trim());
  const rows = chats.data?.pages.flatMap((page) => page.items) ?? [];
  if (accounts.isLoading || (accountId && chats.isLoading))
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (accounts.error || chats.error)
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  if (!accountId)
    return (
      <p role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
      </p>
    );
  return (
    <>
      {personalAccounts.length > 1 && (
        <label className="text-text-secondary flex items-center gap-2 p-2 text-sm">
          <span>{localize('com_ui_leaf_search_account')}</span>
          <select
            className="border-border-medium text-text-primary min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1"
            value={accountId}
            onChange={(event) => setSelectedAccountId(event.target.value)}
          >
            {personalAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {rows.length ? (
        <ul className="divide-y">
          {rows.map((chat) => (
            <li key={chat.id}>
              <button
                type="button"
                className="hover:bg-surface-hover w-full rounded px-3 py-2 text-left"
                onClick={() =>
                  onChoose({
                    kind: 'whatsapp_chat',
                    accountId,
                    chatId: chat.id,
                    label: chat.title?.trim() || chat.id,
                  })
                }
              >
                <span className="block font-medium">{chat.title || chat.id}</span>
                <span className="text-text-secondary block text-xs">
                  {localize('com_ui_leaf_search_whatsapp')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-text-secondary p-4 text-sm">
          {localize('com_ui_leaf_search_no_results')}
        </p>
      )}
      {chats.hasNextPage && (
        <div className="border-t p-2 text-right">
          <Button
            variant="outline"
            size="sm"
            disabled={chats.isFetchingNextPage}
            onClick={() => void chats.fetchNextPage()}
          >
            {localize('com_ui_load_more')}
          </Button>
        </div>
      )}
    </>
  );
}
