import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Input } from '@librechat/client';
import { ArrowLeft, Search, UserRound } from 'lucide-react';
import { EModelEndpoint, PermissionBits } from 'librechat-data-provider';
import { getAgentAvatarUrl, renderAgentAvatar } from '~/utils/agents';
import { useListAgentsQuery } from '~/data-provider/Agents';
import useLocalize from '~/hooks/useLocalize';

export default function RiverChatAssistants() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string>();
  const selectedHeading = useRef<HTMLHeadingElement>(null);
  const agentRows = useRef(new Map<string, HTMLButtonElement>());
  const query = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const selectedAgent = query.data?.data.find((agent) => agent.id === selectedAgentId);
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
  const openAssistant = (agentId: string) =>
    navigate(`/c/new?endpoint=${EModelEndpoint.agents}&agent_id=${encodeURIComponent(agentId)}`);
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
      <div
        data-testid="assistant-layout"
        className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden lg:grid-cols-[minmax(16rem,0.4fr)_minmax(0,1fr)]"
      >
        <section
          aria-label={localize('com_ui_contacts_riverchat_assistants')}
          aria-busy={query.isFetching}
          className={`border-border-light min-h-0 min-w-0 overflow-y-auto border-b p-2 lg:border-r lg:border-b-0 ${
            selectedAgent ? 'hidden lg:block' : 'block'
          }`}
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
                  ref={(node) => {
                    if (node) agentRows.current.set(agent.id, node);
                    else agentRows.current.delete(agent.id);
                  }}
                  variant={agent.id === selectedAgent?.id ? 'secondary' : 'row-action'}
                  size="row"
                  className="w-full justify-start text-left whitespace-normal"
                  aria-pressed={agent.id === selectedAgent?.id}
                  onClick={() => {
                    setSelectedAgentId(agent.id);
                    window.requestAnimationFrame(() => selectedHeading.current?.focus());
                  }}
                >
                  {getAgentAvatarUrl(agent) ? (
                    renderAgentAvatar(agent, { size: 'xs', showBorder: false })
                  ) : (
                    <UserRound aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
                  )}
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
        {selectedAgent && (
          <section
            aria-labelledby="contacts-assistant-detail-title"
            className="border-border-light min-h-0 min-w-0 space-y-5 overflow-y-auto border-t p-4 sm:p-6 lg:border-t-0 lg:border-l"
          >
            <Button
              variant="ghost"
              onClick={() => {
                setSelectedAgentId(undefined);
                window.requestAnimationFrame(() =>
                  agentRows.current.get(selectedAgent.id)?.focus(),
                );
              }}
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              {localize('com_ui_contacts_assistant_back')}
            </Button>
            <div className="space-y-4">
              {renderAgentAvatar(selectedAgent, { size: 'lg' })}
              <h2
                id="contacts-assistant-detail-title"
                ref={selectedHeading}
                tabIndex={-1}
                className="text-xl font-semibold break-words"
              >
                {selectedAgent.name || localize('com_ui_contacts_name_unavailable')}
              </h2>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_contacts_riverchat_assistant_source')}
              </p>
            </div>
            <Button onClick={() => openAssistant(selectedAgent.id)}>
              {localize('com_ui_contacts_assistant_open')}
            </Button>
            {typeof selectedAgent.description === 'string' &&
              selectedAgent.description.length > 0 && (
                <p className="text-text-secondary break-words whitespace-pre-wrap">
                  {selectedAgent.description}
                </p>
              )}
          </section>
        )}
      </div>
    </main>
  );
}
