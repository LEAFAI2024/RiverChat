import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
import { PermissionBits, type LeafGroup } from 'librechat-data-provider';
import { Search, UserRound } from 'lucide-react';
import { currentContext } from '~/data-provider/Leaf/context';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import { useProjectContacts } from '~/data-provider/Leaf/projectContacts';
import { useListAgentsQuery } from '~/data-provider/Agents';
import { getAgentAvatarUrl, renderAgentAvatar } from '~/utils/agents';
import useLocalize from '~/hooks/useLocalize';

export default function ProjectContacts({ userId }: { userId: string }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const context = useLeafContext(userId);
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const groups = useMemo(() => {
    const view = context.data?.accountId === userId ? currentContext(context.data, now) : undefined;
    return context.locked || context.isError
      ? []
      : (view?.groups.filter(
          (group: LeafGroup) =>
            !!group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED'),
        ) ?? []);
  }, [context.data, context.isError, context.locked, now, userId]);
  const [chosenGroupId, setChosenGroupId] = useState('');
  const activeGroupId = context.data?.room?.type === 'single' ? context.data.room.groupIds[0] : '';
  const selectedGroupId = groups.some((group) => group.groupId === chosenGroupId)
    ? chosenGroupId
    : groups.some((group) => group.groupId === activeGroupId)
      ? activeGroupId
      : (groups[0]?.groupId ?? '');
  const contacts = useProjectContacts(
    userId,
    selectedGroupId,
    search,
    !!selectedGroupId && !context.locked,
  );
  const items = contacts.data?.pages.flatMap((page) => page.items) ?? [];
  const visibleItems = items.map((contact) => ({
    ...contact,
    assistants: (agents.data?.data ?? []).filter(
      (agent) =>
        typeof agent.owner_contact?.userId === 'string' &&
        agent.owner_contact.userId.toLowerCase() === contact.userId.toLowerCase(),
    ),
  }));
  const selected = visibleItems.find((contact) => contact.userId === selectedId);
  useEffect(() => {
    if (selectedId && !visibleItems.some((contact) => contact.userId === selectedId))
      setSelectedId('');
  }, [selectedId, visibleItems]);
  return (
    <main className="bg-surface-primary text-text-primary flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="border-border-light flex flex-wrap items-center gap-2 border-b p-3">
        <div className="max-w-80 min-w-48 flex-1">
          <Label htmlFor="project-contact-project" className="sr-only">
            {localize('com_ui_contacts_project_select')}
          </Label>
          <Select value={selectedGroupId} onValueChange={setChosenGroupId}>
            <SelectTrigger id="project-contact-project" disabled={groups.length === 0}>
              <SelectValue placeholder={localize('com_ui_contacts_project_select')} />
            </SelectTrigger>
            <SelectContent>
              {groups.map((group) => (
                <SelectItem key={group.groupId} value={group.groupId}>
                  {group.name || localize('com_ui_contacts_project_id', { id: group.groupId })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-48 flex-1 items-center gap-2">
          <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
          <Input
            role="searchbox"
            aria-label={localize('com_ui_contacts_project_search')}
            placeholder={localize('com_ui_contacts_project_search')}
            value={search}
            disabled={!selectedGroupId}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelectedId('');
            }}
          />
        </div>
      </div>
      {context.locked && (
        <p role="alert" className="p-4">
          {localize('com_ui_contacts_session_locked')}
        </p>
      )}
      {!context.locked && (
        <ReadStatus
          loading={context.isLoading || (contacts.isLoading && !!selectedGroupId)}
          error={context.error ?? (contacts.error as Error | null)}
          retry={() => {
            void context.refetch();
            if (selectedGroupId) void contacts.refetch();
          }}
        />
      )}
      {!context.isLoading && !context.isError && !context.locked && groups.length === 0 && (
        <p role="status" className="text-text-secondary p-4">
          {localize('com_ui_contacts_project_empty')}
        </p>
      )}
      {!!selectedGroupId &&
        !contacts.isLoading &&
        !contacts.isError &&
        visibleItems.length === 0 && (
          <p role="status" className="text-text-secondary p-4">
            {localize('com_ui_contacts_project_no_members')}
          </p>
        )}
      {contacts.data?.pages.some((page) => page.coverage === 'partial') && (
        <p role="status" className="text-text-secondary px-4 py-2 text-sm">
          {localize('com_ui_contacts_project_partial')}
        </p>
      )}
      {agents.isError && (
        <Alert variant="error" className="m-3">
          {localize('com_ui_contacts_project_assistants_error')}
        </Alert>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <section
          aria-label={localize('com_ui_contacts_project_members')}
          className={`${selected ? 'hidden md:flex' : 'flex'} md:border-border-light min-h-0 min-w-0 flex-col overflow-y-auto md:border-r`}
        >
          <ul className="space-y-1 p-2">
            {visibleItems.map((contact) => (
              <li key={contact.userId}>
                <Button
                  variant={selected?.userId === contact.userId ? 'secondary' : 'row-action'}
                  size="row"
                  className="w-full justify-start text-left whitespace-normal"
                  aria-pressed={selected?.userId === contact.userId}
                  onClick={() => {
                    contacts.assertCurrent();
                    setSelectedId(contact.userId);
                  }}
                >
                  <UserRound aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{contact.displayName}</span>
                    {contact.email && (
                      <span className="text-text-secondary block text-xs font-normal break-words">
                        {contact.email}
                      </span>
                    )}
                    <span className="text-text-secondary block text-xs font-normal">
                      {localize('com_ui_contacts_project_member_source')}
                      {contact.assistants.length > 0 &&
                        ` · ${localize('com_ui_contacts_project_assistant_count', { count: contact.assistants.length })}`}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {contacts.hasNextPage && !contacts.isError && (
            <div className="p-4">
              <Button
                variant="outline"
                disabled={contacts.isFetchingNextPage}
                onClick={() => void contacts.fetchNextPage()}
              >
                {localize(
                  contacts.isFetchingNextPage ? 'com_ui_contacts_loading' : 'com_ui_contacts_more',
                )}
              </Button>
            </div>
          )}
        </section>
        <section
          aria-label={localize('com_ui_contacts_project_details')}
          className="min-h-0 min-w-0 overflow-y-auto p-4 sm:p-6"
        >
          {selected ? (
            <>
              <h2 className="text-lg font-semibold break-words">{selected.displayName}</h2>
              {selected.email && (
                <p className="text-text-secondary text-sm break-words">{selected.email}</p>
              )}
              <h3 className="mt-6 font-semibold">
                {localize('com_ui_contacts_project_assistants')}
              </h3>
              {!agents.isError &&
                selected.assistants.length === 0 &&
                (agents.isLoading ? (
                  <p role="status" className="text-text-secondary mt-2 text-sm">
                    {localize('com_ui_contacts_project_assistants_loading')}
                  </p>
                ) : (
                  <p role="status" className="text-text-secondary mt-2 text-sm">
                    {localize('com_ui_contacts_project_no_assistants')}
                  </p>
                ))}
              <ul className="mt-2 space-y-1">
                {selected.assistants.map((agent) => (
                  <li key={agent.id}>
                    <Button
                      variant="row-action"
                      size="row"
                      className="w-full justify-start text-left whitespace-normal"
                      onClick={() => navigate(`/c/new?agent_id=${encodeURIComponent(agent.id)}`)}
                    >
                      {getAgentAvatarUrl(agent) ? (
                        renderAgentAvatar(agent, { size: 'xs', showBorder: false })
                      ) : (
                        <UserRound
                          aria-hidden="true"
                          className="text-text-secondary size-5 shrink-0"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words">
                          {agent.name || localize('com_ui_contacts_name_unavailable')}
                        </span>
                        {agent.description && (
                          <span className="text-text-secondary block text-xs font-normal break-words">
                            {agent.description}
                          </span>
                        )}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_contacts_project_select_member')}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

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
    <Alert variant="error" className="m-3">
      <p>{localize('com_ui_contacts_error')}</p>
      {retry && (
        <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
          {localize('com_ui_contacts_retry')}
        </Button>
      )}
    </Alert>
  );
}
