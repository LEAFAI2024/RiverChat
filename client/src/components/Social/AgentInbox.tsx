import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Button, Spinner } from '@librechat/client';
import { MutationKeys, PermissionBits, dataService } from 'librechat-data-provider';
import { useListAgentsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function AgentInbox() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const agentQuery = useListAgentsQuery({ requiredPermission: PermissionBits.EDIT });
  const [agentId, setAgentId] = useState('');
  const [hubMessageId, setHubMessageId] = useState('');
  const [error, setError] = useState(false);
  const openMutation = useMutation(
    ({ agentId: receivingAgentId, messageId }: { agentId: string; messageId: string }) =>
      dataService.openSocialAgentHubMessage(receivingAgentId, messageId),
    { mutationKey: [MutationKeys.socialAgentHubMessageOpen] },
  );

  const openMessage = async () => {
    const messageId = hubMessageId.trim();
    if (!agentId || !messageId || openMutation.isLoading) return;
    setError(false);
    try {
      const receipt = await openMutation.mutateAsync({ agentId, messageId });
      navigate(`/c/${encodeURIComponent(receipt.conversationId)}`);
    } catch {
      setError(true);
    }
  };

  const agents = agentQuery.data?.data ?? [];
  const isLoading = openMutation.isLoading;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">{localize('com_social_agent_inbox_title')}</h1>
      <p>{localize('com_social_agent_inbox_description')}</p>
      <label className="flex flex-col gap-2">
        <span>{localize('com_social_agent_inbox_agent')}</span>
        <select
          aria-label={localize('com_social_agent_inbox_agent')}
          className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
          disabled={isLoading}
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
        >
          <option value="">{localize('com_social_agent_inbox_choose_agent')}</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name || agent.id}
            </option>
          ))}
        </select>
      </label>
      {agentQuery.isLoading ? (
        <p role="status">{localize('com_social_agent_inbox_agents_loading')}</p>
      ) : null}
      {agentQuery.isError ? (
        <p role="alert">{localize('com_social_agent_inbox_agents_error')}</p>
      ) : null}
      <label className="flex flex-col gap-2">
        <span>{localize('com_social_agent_inbox_message_id')}</span>
        <input
          aria-label={localize('com_social_agent_inbox_message_id')}
          autoComplete="off"
          className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-3 py-2"
          disabled={isLoading}
          value={hubMessageId}
          onChange={(event) => setHubMessageId(event.target.value)}
        />
      </label>
      <Button
        disabled={!agentId || !hubMessageId.trim() || isLoading}
        onClick={() => void openMessage()}
      >
        {isLoading ? <Spinner className="size-4" /> : null}
        {localize('com_social_agent_inbox_open_chat')}
      </Button>
      {isLoading ? <p role="status">{localize('com_social_agent_inbox_loading')}</p> : null}
      {error ? <p role="alert">{localize('com_social_agent_inbox_error')}</p> : null}
    </main>
  );
}
