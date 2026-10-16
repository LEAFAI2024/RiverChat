import { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Menu, Search, UserRound, X } from 'lucide-react';
import {
  Alert,
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@librechat/client';
import type { WhatsAppContact } from '../../../../../packages/data-provider/src/contacts';
import {
  contactHumanName,
  useWhatsAppContacts,
  whatsappContactPath,
} from '~/data-provider/Leaf/contacts';
import { useWhatsAppAccounts, useWhatsAppSession } from '~/data-provider/Leaf/whatsapp';
import { useAuthContext } from '~/hooks/AuthContext';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import useLocalize from '~/hooks/useLocalize';
import { formatDisplayDateTime } from '~/utils/date';
import Detail from './Detail';
import Community from './Community';
import { useLeafContext } from '~/data-provider/Leaf/hooks';

function ReadStatus({
  loading,
  error,
  retry,
}: {
  loading?: boolean;
  error?: Error | null;
  retry?: () => void;
}) {
  const localize = useLocalize();
  if (loading)
    return (
      <p role="status" className="p-4 text-sm text-text-secondary">
        {localize('com_ui_contacts_loading')}
      </p>
    );
  if (!error) return null;
  return (
    <Alert variant="error" className="m-4">
      <p>{localize('com_ui_contacts_error')}</p>
      {retry && (
        <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
          {localize('com_ui_contacts_retry')}
        </Button>
      )}
    </Alert>
  );
}

function ContactList({ userId, accountId }: { userId: string; accountId: string }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const [view, setView] = useState({ accountId, search: '', selectedId: '' });
  if (view.accountId !== accountId) setView({ accountId, search: '', selectedId: '' });
  const search = view.accountId === accountId ? view.search : '';
  const selectedId = view.accountId === accountId ? view.selectedId : '';
  const contacts = useWhatsAppContacts(userId, accountId, search, !!accountId);
  const items = contacts.data?.pages.flatMap((page) => page.items);
  const selected = items?.find((contact) => contact.id === selectedId);
  const title = (contact: WhatsAppContact) =>
    contactHumanName(contact).displayName ??
    contact.phone ??
    localize('com_ui_contacts_name_unavailable');
  const searching =
    contacts.isSearchPending ||
    (search.trim().length > 0 && contacts.isFetching && !contacts.isFetchingNextPage);
  const loading = !searching && contacts.isLoading;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
      <section
        aria-label={localize('com_ui_contacts_list')}
        className={`${selected ? 'hidden md:flex' : 'flex'} min-h-0 min-w-0 flex-col md:border-r md:border-border-light`}
      >
        <div className="relative m-3 shrink-0">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
          />
          <Input
            ref={input}
            role="searchbox"
            value={search}
            disabled={!accountId}
            aria-label={localize('com_ui_contacts_search')}
            placeholder={localize('com_ui_contacts_search')}
            className="pl-9 pr-9"
            onChange={(event) => setView({ accountId, search: event.target.value, selectedId: '' })}
          />
          {search.length > 0 && (
            <Button
              variant="section-action"
              size="icon-xs"
              className="absolute right-1 top-1/2 -translate-y-1/2"
              aria-label={localize('com_ui_contacts_clear_search')}
              onClick={() => {
                setView({ accountId, search: '', selectedId: '' });
                input.current?.focus();
              }}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          )}
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          aria-busy={searching || contacts.isFetching}
        >
          {searching && (
            <p role="status" className="p-4 text-sm text-text-secondary">
              {localize('com_ui_contacts_searching')}
            </p>
          )}
          {accountId && (
            <ReadStatus
              loading={loading}
              error={contacts.isSearchPending ? null : contacts.error}
              retry={() => void contacts.refetch()}
            />
          )}
          {items?.length === 0 && !searching && !loading && !contacts.isError && (
            <p role="status" className="p-4 text-sm text-text-secondary">
              {localize(search.trim() ? 'com_ui_contacts_no_results' : 'com_ui_contacts_empty')}
            </p>
          )}
          <ul aria-label={localize('com_ui_contacts_list')} className="space-y-1 px-2">
            {items?.map((contact) => (
              <li key={contact.id}>
                <Button
                  ref={(node) => {
                    if (node) rows.current.set(contact.id, node);
                    else rows.current.delete(contact.id);
                  }}
                  variant={selected?.id === contact.id ? 'secondary' : 'row-action'}
                  aria-pressed={selected?.id === contact.id}
                  aria-controls="contacts-detail"
                  className="h-auto w-full justify-start whitespace-normal p-3 text-left"
                  onClick={() => {
                    contacts.assertCurrent();
                    setView({ ...view, selectedId: contact.id });
                  }}
                >
                  <UserRound aria-hidden="true" className="size-5 shrink-0 text-text-secondary" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{title(contact)}</span>
                    {contact.displayName && contact.phone && (
                      <span className="block break-words text-xs font-normal text-text-secondary">
                        {contact.phone}
                      </span>
                    )}
                    <span className="block text-xs font-normal text-text-secondary">
                      {localize('com_ui_contacts_source_whatsapp')}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {contacts.hasNextPage && !contacts.isError && !contacts.isSearchPending && (
            <div className="p-4">
              <Button
                variant="outline"
                disabled={contacts.isFetching}
                onClick={() => void contacts.fetchNextPage()}
              >
                {localize(
                  contacts.isFetchingNextPage ? 'com_ui_contacts_loading' : 'com_ui_contacts_more',
                )}
              </Button>
            </div>
          )}
          {contacts.data && (
            <p className="p-4 text-xs text-text-secondary">
              {localize('com_ui_contacts_read_at')}{' '}
              <time dateTime={contacts.data.pages[0].sourceReadAt}>
                {formatDisplayDateTime(new Date(contacts.data.pages[0].sourceReadAt))}
              </time>
            </p>
          )}
        </div>
      </section>
      <div
        id="contacts-detail"
        className={`${selected ? 'block' : 'hidden md:block'} min-h-0 min-w-0 overflow-y-auto`}
      >
        {selected ? (
          <Detail
            userId={userId}
            contact={selected}
            title={title(selected)}
            back={() => {
              setView({ ...view, selectedId: '' });
              window.requestAnimationFrame(() => rows.current.get(selected.id)?.focus());
            }}
            openChat={() => {
              contacts.assertCurrent();
              navigate(whatsappContactPath(selected, accountId));
            }}
          />
        ) : (
          <p className="p-6 text-sm text-text-secondary">
            {localize('com_ui_contacts_select_contact')}
          </p>
        )}
      </div>
    </div>
  );
}

function AccountContacts({ userId }: { userId: string }) {
  const localize = useLocalize();
  const accounts = useWhatsAppAccounts(userId);
  const [chosenId, setChosenId] = useState<string>();
  let candidate = chosenId ?? accounts.data?.preferredAccountId;
  if (candidate === undefined && accounts.data?.accounts.length === 1)
    candidate = accounts.data.accounts[0].id;
  const selected =
    accounts.active && !accounts.isError
      ? accounts.data?.accounts.find((account) => account.id === candidate)
      : undefined;
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-surface-primary text-text-primary">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border-light p-3">
        {accounts.active &&
          !accounts.isError &&
          accounts.data &&
          accounts.data.accounts.length > 0 && (
            <div className="flex min-w-0 items-center gap-2 sm:ml-auto">
              <Label htmlFor="contacts-account">{localize('com_ui_contacts_account')}</Label>
              <Select value={selected?.id ?? ''} onValueChange={setChosenId}>
                <SelectTrigger id="contacts-account" className="w-48 min-w-0 [&>span]:truncate">
                  <SelectValue placeholder={localize('com_ui_contacts_select_account')} />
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
      </header>
      {!accounts.active && (
        <p role="alert" className="p-4">
          {localize('com_ui_contacts_session_locked')}
        </p>
      )}
      {accounts.active && (
        <ReadStatus
          loading={accounts.isLoading}
          error={accounts.error}
          retry={() => void accounts.refetch()}
        />
      )}
      {accounts.active && !accounts.isError && accounts.data?.accounts.length === 0 && (
        <p role="status" className="p-6 text-text-secondary">
          {localize('com_ui_contacts_no_account')}
        </p>
      )}
      {accounts.active &&
        !accounts.isError &&
        accounts.data &&
        accounts.data.accounts.length > 0 &&
        !selected && (
          <p role="status" className="p-6 text-text-secondary">
            {localize('com_ui_contacts_select_account')}
          </p>
        )}
      {accounts.active &&
        !accounts.isError &&
        accounts.data &&
        accounts.data.accounts.length > 0 && (
          <ContactList userId={userId} accountId={selected?.id ?? ''} />
        )}
    </main>
  );
}

function CommunityGroups({ userId }: { userId: string }) {
  const localize = useLocalize();
  const context = useLeafContext(userId);
  const [chosen, setChosen] = useState('');
  const groups = context.locked || context.isError ? [] : (context.data?.groups ?? []);
  const selected = groups.find((item) => item.groupId === chosen);
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border-light p-3">
        <Label htmlFor="contacts-group">{localize('com_ui_leaf_group')}</Label>
        <Select value={selected?.groupId ?? ''} onValueChange={setChosen}>
          <SelectTrigger id="contacts-group" className="w-64">
            <SelectValue placeholder={localize('com_ui_contacts_choose_group')} />
          </SelectTrigger>
          <SelectContent>
            {groups.map((item) => (
              <SelectItem key={item.groupId} value={item.groupId}>
                {item.name || localize('com_ui_leaf_group_id', { id: item.groupId })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <ReadStatus
        loading={context.isLoading}
        error={context.error}
        retry={() => void context.refetch()}
      />
      {context.locked && (
        <p role="alert" className="p-4">
          {localize('com_ui_contacts_session_locked')}
        </p>
      )}
      {selected && !context.locked && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Community
            key={`${userId}:${selected.groupId}`}
            userId={userId}
            groupId={selected.groupId}
          />
        </div>
      )}
    </section>
  );
}

function ContactsWorkspace({ userId }: { userId: string }) {
  const localize = useLocalize();
  const { setSidebarOpen } = useSidebarToggle();
  const [scope, setScope] = useState<'personal' | 'community'>('personal');
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <nav
        aria-label={localize('com_ui_contacts_scope')}
        className="flex shrink-0 gap-2 border-b border-border-light p-3"
      >
        <Button
          variant="header-action"
          size="icon-sm"
          aria-label={localize('com_ui_contacts_navigation')}
          onClick={() => setSidebarOpen(true)}
        >
          <Menu aria-hidden="true" className="size-4" />
        </Button>
        <h1 className="text-lg font-semibold">{localize('com_ui_contacts_title')}</h1>
        <Button
          variant={scope === 'personal' ? 'secondary' : 'outline'}
          aria-pressed={scope === 'personal'}
          onClick={() => setScope('personal')}
        >
          {localize('com_ui_contacts_personal')}
        </Button>
        <Button
          variant={scope === 'community' ? 'secondary' : 'outline'}
          aria-pressed={scope === 'community'}
          onClick={() => setScope('community')}
        >
          {localize('com_ui_contacts_community')}
        </Button>
      </nav>
      {scope === 'personal' ? (
        <AccountContacts userId={userId} />
      ) : (
        <CommunityGroups userId={userId} />
      )}
    </div>
  );
}

export default function ContactsPage() {
  const { user, isAuthenticated } = useAuthContext();
  const { session } = useWhatsAppSession(user?.id ?? '');
  if (!isAuthenticated || user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return <ContactsWorkspace key={`${user.id}:${session.generation}`} userId={user.id} />;
}
