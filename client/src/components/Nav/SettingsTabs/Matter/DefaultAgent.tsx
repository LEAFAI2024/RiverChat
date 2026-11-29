import { useEffect, useMemo, useState } from 'react';
import { Dropdown, useToastContext } from '@librechat/client';
import { useGetUserQuery, useUpdateUserPreferencesMutation } from '~/data-provider';
import { MATTER_DEFAULT_AGENT_MASTER } from '~/components/Leaf/Matter/preferences';
import { useAgentsMapContext } from '~/Providers';
import { useLocalize } from '~/hooks';

export default function MatterDefaultAgent() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: user } = useGetUserQuery();
  const agentsMap = useAgentsMapContext();
  const savedAgentId = user?.personalization?.matterDefaultAgentId ?? MATTER_DEFAULT_AGENT_MASTER;
  const [agentId, setAgentId] = useState(savedAgentId);

  useEffect(() => setAgentId(savedAgentId), [savedAgentId]);

  const options = useMemo(
    () => [
      { value: MATTER_DEFAULT_AGENT_MASTER, label: localize('com_ui_matter_default_agent_master') },
      ...Object.values(agentsMap ?? {})
        .flatMap((agent) =>
          agent?.id && agent.id !== MATTER_DEFAULT_AGENT_MASTER
            ? [{ value: agent.id, label: agent.name || agent.id }]
            : [],
        )
        .sort((left, right) => left.label.localeCompare(right.label)),
      ...(savedAgentId !== MATTER_DEFAULT_AGENT_MASTER && !agentsMap?.[savedAgentId]
        ? [{ value: savedAgentId, label: localize('com_ui_matter_default_agent_unavailable') }]
        : []),
    ],
    [agentsMap, localize, savedAgentId],
  );

  const mutation = useUpdateUserPreferencesMutation({
    onSuccess: () =>
      showToast({ message: localize('com_ui_preferences_updated'), status: 'success' }),
    onError: () => {
      setAgentId(savedAgentId);
      showToast({ message: localize('com_ui_error_updating_preferences'), status: 'error' });
    },
  });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div id="matter-default-agent-label" className="text-text-primary text-sm">
            {localize('com_ui_matter_default_agent')}
          </div>
        </div>
        <Dropdown
          value={agentId}
          options={options}
          onChange={(value) => {
            if (value !== MATTER_DEFAULT_AGENT_MASTER && !agentsMap?.[value]) return;
            setAgentId(value);
            mutation.mutate({ matterDefaultAgentId: value });
          }}
          disabled={mutation.isLoading || !user}
          testId="matter-default-agent"
          aria-labelledby="matter-default-agent-label"
          aria-describedby="matter-default-agent-description"
          className="shrink-0"
          triggerClassName="w-full sm:w-[18rem]"
        />
      </div>
      <p id="matter-default-agent-description" className="text-text-secondary text-xs">
        {localize('com_ui_matter_default_agent_warning')}
      </p>
    </div>
  );
}
