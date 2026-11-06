import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Label } from '@librechat/client';
import {
  dataService,
  EModelEndpoint,
  isEphemeralAgentId,
  PermissionBits,
  QueryKeys,
} from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import { useWorkspaceMaster } from '~/data-provider/Workspace/hooks';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useLocalize from '~/hooks/useLocalize';
import { MasterFailure } from './Master';
import Builder from './Builder';

export default function Setup() {
  const localize = useLocalize();
  const [agentId, setAgentId] = useState('');
  const master = useWorkspaceMaster();
  const { data: endpoints } = useQuery<TEndpointsConfig>(
    [QueryKeys.endpoints],
    () => dataService.getAIEndpoints(),
    { enabled: false },
  );
  const agentConfig = endpoints?.[EModelEndpoint.agents];
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const choices = agents.data?.data.filter((agent) => !isEphemeralAgentId(agent.id));
  const canSubmit =
    !!agentConfig &&
    agents.isSuccess &&
    !agents.isFetching &&
    choices?.some((agent) => agent.id === agentId) &&
    !master.isLoading &&
    !master.isSuccess;
  return (
    <section
      id="master-setup"
      aria-labelledby="master-setup-title"
      className="border-border-light mb-6 space-y-3 border-b pb-5"
    >
      <h2 id="master-setup-title" className="text-lg font-semibold">
        {localize('com_ui_workspace_setup')}
      </h2>
      <p>{localize('com_ui_workspace_setup_help')}</p>
      {!agentConfig && <p role="alert">{localize('com_ui_workspace_agents_disabled')}</p>}
      {agentConfig && agents.isFetching && (
        <p role="status">{localize('com_ui_workspace_agents_loading')}</p>
      )}
      {agents.isError && (
        <div role="alert">
          <p>{localize('com_ui_workspace_agents_error')}</p>
          <Button
            variant="outline"
            disabled={agents.isFetching}
            onClick={() => void agents.refetch()}
          >
            {localize('com_ui_workspace_retry')}
          </Button>
        </div>
      )}
      {agents.isSuccess && choices && choices.length > 0 && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) master.mutate({ agentId });
          }}
        >
          <Label htmlFor="master-saved-agent">{localize('com_ui_workspace_saved_agent')}</Label>
          <select
            id="master-saved-agent"
            value={agentId}
            disabled={master.isLoading || master.isSuccess || agents.isFetching}
            onChange={(event) => setAgentId(event.target.value)}
            className="bg-surface-primary text-text-primary border-border-medium block w-full rounded border p-2"
          >
            <option value="">{localize('com_ui_workspace_select_agent')}</option>
            {choices.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name || agent.id}
              </option>
            ))}
          </select>
          <Button type="submit" disabled={!canSubmit}>
            {localize('com_ui_workspace_setup')}
          </Button>
        </form>
      )}
      {agentConfig && agents.isSuccess && choices?.length === 0 && (
        <>
          {agentConfig.disableBuilder === true ? (
            <p>{localize('com_ui_workspace_admin_managed_agents')}</p>
          ) : (
            <>
              <p>{localize('com_ui_workspace_no_agents')}</p>
              <Builder />
            </>
          )}
          <Button
            variant="outline"
            disabled={agents.isFetching}
            onClick={() => void agents.refetch()}
          >
            {localize('com_ui_workspace_refresh_agents')}
          </Button>
        </>
      )}
      {master.isLoading && <p role="status">{localize('com_ui_workspace_pending')}</p>}
      {master.isError && (
        <div role="alert">
          <MasterFailure error={master.error} />
        </div>
      )}
      {master.data && <p role="status">{localize('com_ui_workspace_setup_done')}</p>}
    </section>
  );
}
