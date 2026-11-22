import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Menu, Search, X } from 'lucide-react';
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
import type { LeafGroup } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { WhatsAppContact } from '../../../../../packages/data-provider/src/contacts';
import {
  contactHumanName,
  contactPhoneLabel,
  useWhatsAppContacts,
  whatsappContactPath,
} from '~/data-provider/Leaf/contacts';
import { useWhatsAppAccounts } from '~/data-provider/Leaf/whatsapp';
import { currentContext } from '~/data-provider/Leaf/context';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import CompanyContacts from './CompanyContacts';
import useLocalize from '~/hooks/useLocalize';
import RiverChatAssistants from './RiverChat';
import PersonalContacts from './Personal';
import Community from './Community';
import Detail from './Detail';
import ContactAvatar from './ContactAvatar';
import { useWhatsAppAvatars } from '~/data-provider/Leaf/whatsappAvatars';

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
      <p role="status" className="text-text-secondary p-4 text-sm">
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
  const avatars = useWhatsAppAvatars(
    userId,
    accountId,
    items?.map((contact) => contact.id) ?? [],
    Boolean(accountId && contacts.active),
  );
  const selected = items?.find((contact) => contact.id === selectedId);
  const title = (contact: WhatsAppContact) =>
    contactHumanName(contact).displayName ??
    contactPhoneLabel(contact) ??
    localize('com_ui_contacts_name_unavailable');
  const searching =
    contacts.isSearchPending ||
    (search.trim().length > 0 && contacts.isFetching && !contacts.isFetchingNextPage);
  const loading = !searching && contacts.isLoading;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <section
        aria-label={localize('com_ui_contacts_list')}
        className="border-border-light min-w-0 border-b"
      >
        <div className="m-3 flex min-w-0 shrink-0 items-center gap-2">
          <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
          <Input
            ref={input}
            role="searchbox"
            value={search}
            disabled={!accountId}
            aria-label={localize('com_ui_contacts_search')}
            placeholder={localize('com_ui_contacts_search')}
            className="min-w-0 flex-1"
            onChange={(event) => setView({ accountId, search: event.target.value, selectedId: '' })}
          />
          {search.length > 0 && (
            <Button
              variant="section-action"
              size="icon-xs"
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
            <p role="status" className="text-text-secondary p-4 text-sm">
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
            <p role="status" className="text-text-secondary p-4 text-sm">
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
                  size="row"
                  aria-pressed={selected?.id === contact.id}
                  aria-controls="contacts-detail"
                  className="w-full justify-start text-left whitespace-normal"
                  onClick={() => {
                    contacts.assertCurrent();
                    setView({ ...view, selectedId: contact.id });
                  }}
                >
                  <ContactAvatar src={avatars.data?.get(contact.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{title(contact)}</span>
                    {contact.displayName && contactPhoneLabel(contact) && (
                      <span className="text-text-secondary block text-xs font-normal break-words">
                        {contactPhoneLabel(contact)}
                      </span>
                    )}
                    <span className="text-text-secondary block text-xs font-normal">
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
            <p className="text-text-secondary p-4 text-xs">
              {localize('com_ui_contacts_read_at')}{' '}
              <time dateTime={contacts.data.pages[0].sourceReadAt}>
                {formatDisplayDateTime(new Date(contacts.data.pages[0].sourceReadAt))}
              </time>
            </p>
          )}
        </div>
      </section>
      <div id="contacts-detail" className="min-w-0">
        {selected ? (
          <Detail
            userId={userId}
            contact={selected}
            title={title(selected)}
            avatarUrl={avatars.data?.get(selected.id)}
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
          <p className="text-text-secondary p-6 text-sm">
            {localize('com_ui_contacts_select_contact')}
          </p>
        )}
      </div>
    </div>
  );
}

function AccountContacts({
  userId,
  kind,
  renderHeader,
}: {
  userId: string;
  kind: 'personal' | 'company';
  renderHeader: (accountPicker?: ReactNode) => ReactNode;
}) {
  const localize = useLocalize();
  const accounts = useWhatsAppAccounts(userId);
  const [chosenId, setChosenId] = useState<string>();
  const available = accounts.data?.accounts.filter((account) => account.kind === kind) ?? [];
  const assignedPrivateAccounts = available.filter(
    (account) =>
      account.kind === 'personal' &&
      'assignedToCurrentUser' in account &&
      account.assignedToCurrentUser === true,
  );
  const candidate =
    available.find((account) => account.id === chosenId)?.id ??
    available.find((account) => account.id === accounts.data?.preferredAccountId)?.id ??
    (assignedPrivateAccounts.length === 1 ? assignedPrivateAccounts[0].id : undefined) ??
    (available.length === 1 ? available[0].id : undefined);
  const selected =
    accounts.active && !accounts.isError
      ? available.find((account) => account.id === candidate)
      : undefined;
  const accountPicker = accounts.active && !accounts.isError && available.length > 0 && (
    <div className="ms-auto max-w-64 min-w-0 grow basis-40">
      <Label htmlFor="contacts-account" className="sr-only">
        {localize('com_ui_contacts_account')}
      </Label>
      <Select value={selected?.id ?? ''} onValueChange={setChosenId}>
        <SelectTrigger
          id="contacts-account"
          className="min-w-0 [&>svg]:shrink-0"
          title={selected?.label}
        >
          <SelectValue placeholder={localize('com_ui_contacts_select_account')} />
        </SelectTrigger>
        <SelectContent align="end" className="max-w-[var(--radix-select-content-available-width)]">
          {available.map((account) => (
            <SelectItem key={account.id} value={account.id} className="wrap-anywhere">
              {account.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
  return (
    <>
      {renderHeader(accountPicker)}
      <main className="bg-surface-primary text-text-primary flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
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
        {accounts.active && !accounts.isError && accounts.data && available.length === 0 && (
          <p role="status" className="text-text-secondary p-6">
            {localize('com_ui_contacts_no_account')}
          </p>
        )}
        {accounts.active &&
          !accounts.isError &&
          accounts.data &&
          available.length > 0 &&
          !selected && (
            <p role="status" className="text-text-secondary p-6">
              {localize('com_ui_contacts_select_account')}
            </p>
          )}
        {accounts.active && !accounts.isError && accounts.data && selected?.kind === 'company' && (
          <CompanyContacts
            key={`${userId}:${selected.id}`}
            userId={userId}
            accountId={selected.id}
          />
        )}
        {accounts.active && !accounts.isError && accounts.data && selected?.kind === 'personal' && (
          <ContactList userId={userId} accountId={selected.id} />
        )}
      </main>
    </>
  );
}

function CommunityGroups({ userId }: { userId: string }) {
  const localize = useLocalize();
  const context = useLeafContext(userId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const view = context.data?.accountId === userId ? currentContext(context.data, now) : undefined;
  const groups =
    context.locked || context.isError
      ? []
      : (view?.groups.filter(
          (group: LeafGroup) =>
            !!group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED'),
        ) ?? []);
  const activeSingleRoom = view?.room?.type === 'single' ? view.room : undefined;
  const activeGroupId = activeSingleRoom?.groupIds[0];
  const selected = groups.find((item) => item.groupId === activeGroupId);
  const roomReady = activeSingleRoom?.state === 'READY';
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex flex-wrap items-center gap-2 border-b p-3">
        {selected && (
          <>
            <span className="text-text-secondary">{localize('com_ui_leaf_group')}</span>
            <span className="text-text-primary">
              {selected.name || localize('com_ui_leaf_group_id', { id: selected.groupId })}
            </span>
          </>
        )}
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
      {!context.isLoading &&
        !context.isError &&
        !context.locked &&
        context.data &&
        (!selected || !roomReady) && (
          <p role="status" className="text-text-secondary p-4">
            {activeSingleRoom
              ? localize('com_ui_contacts_active_group_unavailable')
              : localize('com_ui_contacts_active_group_required')}
          </p>
        )}
      {selected && roomReady && !context.locked && (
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
  const [scope, setScope] = useState<'personal' | 'riverchat' | 'community'>('personal');
  const [personalSource, setPersonalSource] = useState<'saved' | 'whatsapp'>('saved');
  const [riverChatSource, setRiverChatSource] = useState<'assistants' | 'whatsapp'>('assistants');
  const selectedNavigationClass =
    "relative after:absolute after:inset-x-3 after:bottom-0 after:content-[''] after:border-b-2 after:border-status-info bg-status-info-subtle text-status-info";
  const renderHeader = (accountPicker?: ReactNode, sourcePicker?: ReactNode) => (
    <header className="border-border-light flex shrink-0 flex-col gap-3 border-b p-3">
      <div className="flex min-w-0 items-center gap-3">
        <Button
          variant="header-action"
          size="icon-sm"
          aria-label={localize('com_ui_contacts_navigation')}
          onClick={() => setSidebarOpen(true)}
        >
          <Menu aria-hidden="true" className="size-4" />
        </Button>
        <h1 className="text-lg font-semibold">{localize('com_ui_contacts_title')}</h1>
        <nav
          aria-label={localize('com_ui_contacts_scope')}
          className="flex min-w-0 flex-1 snap-x snap-proximity gap-2 overflow-x-auto whitespace-nowrap pb-1"
        >
          <Button
            variant={scope === 'personal' ? 'secondary' : 'outline'}
            className={`${scope === 'personal' ? selectedNavigationClass : ''} shrink-0 snap-start`}
            aria-pressed={scope === 'personal'}
            onClick={() => setScope('personal')}
          >
            {localize('com_ui_contacts_personal')}
          </Button>
          <Button
            variant={scope === 'riverchat' ? 'secondary' : 'outline'}
            className={`${scope === 'riverchat' ? selectedNavigationClass : ''} shrink-0 snap-start`}
            aria-pressed={scope === 'riverchat'}
            onClick={() => setScope('riverchat')}
          >
            {localize('com_ui_contacts_riverchat')}
          </Button>
          <Button
            variant={scope === 'community' ? 'secondary' : 'outline'}
            className={`${scope === 'community' ? selectedNavigationClass : ''} shrink-0 snap-start`}
            aria-pressed={scope === 'community'}
            onClick={() => setScope('community')}
          >
            {localize('com_ui_contacts_community')}
          </Button>
        </nav>
      </div>
      <div className="border-border-light bg-surface-secondary flex min-h-12 flex-wrap items-center gap-2 rounded-md border p-2">
        <span className="text-text-secondary shrink-0 px-1 text-xs font-semibold uppercase tracking-wide">
          {localize('com_ui_contacts_current_view')}
        </span>
        {sourcePicker ?? (
          <span className="text-text-primary px-2 text-sm">
            {localize('com_ui_contacts_community')}
          </span>
        )}
        {accountPicker}
      </div>
    </header>
  );
  const personalSourcePicker = (
    <nav
      aria-label={localize('com_ui_contacts_personal_sources')}
      className="flex min-w-0 snap-x snap-proximity gap-2 overflow-x-auto whitespace-nowrap pb-1"
    >
      <Button
        variant={personalSource === 'saved' ? 'secondary' : 'outline'}
        className={`${personalSource === 'saved' ? selectedNavigationClass : ''} shrink-0 snap-start`}
        aria-pressed={personalSource === 'saved'}
        onClick={() => setPersonalSource('saved')}
      >
        {localize('com_ui_contacts_personal_saved')}
      </Button>
      <Button
        variant={personalSource === 'whatsapp' ? 'secondary' : 'outline'}
        className={`${personalSource === 'whatsapp' ? selectedNavigationClass : ''} shrink-0 snap-start`}
        aria-pressed={personalSource === 'whatsapp'}
        onClick={() => setPersonalSource('whatsapp')}
      >
        {localize('com_ui_contacts_source_whatsapp_personal')}
      </Button>
    </nav>
  );
  const riverChatSourcePicker = (
    <nav
      aria-label={localize('com_ui_contacts_riverchat_sources')}
      className="flex min-w-0 snap-x snap-proximity gap-2 overflow-x-auto whitespace-nowrap pb-1"
    >
      <Button
        variant={riverChatSource === 'assistants' ? 'secondary' : 'outline'}
        className={`${riverChatSource === 'assistants' ? selectedNavigationClass : ''} shrink-0 snap-start`}
        aria-pressed={riverChatSource === 'assistants'}
        onClick={() => setRiverChatSource('assistants')}
      >
        {localize('com_ui_contacts_riverchat_assistants')}
      </Button>
      <Button
        variant={riverChatSource === 'whatsapp' ? 'secondary' : 'outline'}
        className={`${riverChatSource === 'whatsapp' ? selectedNavigationClass : ''} shrink-0 snap-start`}
        aria-pressed={riverChatSource === 'whatsapp'}
        onClick={() => setRiverChatSource('whatsapp')}
      >
        {localize('com_ui_contacts_source_whatsapp_company')}
      </Button>
    </nav>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {scope === 'personal' && personalSource === 'saved' && (
        <>
          {renderHeader(undefined, personalSourcePicker)}
          <PersonalContacts userId={userId} />
        </>
      )}
      {scope === 'personal' && personalSource === 'whatsapp' && (
        <AccountContacts
          userId={userId}
          kind="personal"
          renderHeader={(accountPicker) => renderHeader(accountPicker, personalSourcePicker)}
        />
      )}
      {scope === 'riverchat' && riverChatSource === 'assistants' && (
        <>
          {renderHeader(undefined, riverChatSourcePicker)}
          <RiverChatAssistants />
        </>
      )}
      {scope === 'riverchat' && riverChatSource === 'whatsapp' && (
        <AccountContacts
          userId={userId}
          kind="company"
          renderHeader={(accountPicker) => renderHeader(accountPicker, riverChatSourcePicker)}
        />
      )}
      {scope === 'community' && (
        <>
          {renderHeader()}
          <CommunityGroups userId={userId} />
        </>
      )}
    </div>
  );
}

export default function ContactsPage() {
  const { user, isAuthenticated } = useAuthContext();
  if (!isAuthenticated || user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return <ContactsWorkspace key={user.id} userId={user.id} />;
}
