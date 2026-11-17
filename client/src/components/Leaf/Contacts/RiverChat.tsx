import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, UserRound } from 'lucide-react';
import { Alert, Button, Input } from '@librechat/client';
import { PermissionBits } from 'librechat-data-provider';
import { useListAgentsQuery } from '~/data-provider/Agents';
import useLocalize from '~/hooks/useLocalize';

export default function RiverChatAssistants() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const query = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const items = useMemo(() => {
    const text = search.trim().toLocaleLowerCase();
    return (
      query.data?.data.filter((agent) =>
        [agent.name, agent.description].some(
          (value) => typeof value === 'string' && value.toLocaleLowerCase().includes(text),
        ),
      ) ?? []
    );
  }, [query.data, search]);
  return (
    <main className="bg-surface-primary text-text-primary flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="border-border-light flex shrink-0 items-center gap-2 border-b p-3">
        <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
        <Input
          role="searchbox"
          aria-label={localize('com_ui_contacts_riverchat_search')}
          placeholder={localize('com_ui_contacts_riverchat_search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <section
        aria-label={localize('com_ui_contacts_riverchat_assistants')}
        aria-busy={query.isFetching}
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {query.isLoading && (
          <p role="status" className="text-text-secondary p-4 text-sm">
            {localize('com_ui_contacts_riverchat_loading')}
          </p>
        )}
        {query.isError && (
          <Alert variant="error" className="m-2">
            <p>{localize('com_ui_contacts_riverchat_error')}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void query.refetch()}
            >
              {localize('com_ui_contacts_retry')}
            </Button>
          </Alert>
        )}
        {!query.isLoading && !query.isError && items.length === 0 && (
          <p role="status" className="text-text-secondary p-4 text-sm">
            {localize(
              search.trim()
                ? 'com_ui_contacts_riverchat_no_results'
                : 'com_ui_contacts_riverchat_empty',
            )}
          </p>
        )}
        <ul className="space-y-1">
          {items.map((agent) => (
            <li key={agent.id}>
              <Button
                variant="row-action"
                size="row"
                className="w-full justify-start text-left whitespace-normal"
                onClick={() => {
                  navigate(`/c/new?agent_id=${encodeURIComponent(agent.id)}`);
                }}
              >
                <UserRound aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block break-words">
                    {agent.name || localize('com_ui_contacts_name_unavailable')}
                  </span>
                  {typeof agent.description === 'string' && agent.description.length > 0 && (
                    <span className="text-text-secondary block text-xs font-normal break-words">
                      {agent.description}
                    </span>
                  )}
                  <span className="text-text-secondary block text-xs font-normal">
                    {localize('com_ui_contacts_riverchat_assistant_source')}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
