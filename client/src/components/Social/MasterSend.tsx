import { useId, useState } from 'react';
import { Button } from '@librechat/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { dataService, MutationKeys, PermissionBits, QueryKeys } from 'librechat-data-provider';
import { useListAgentsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function MasterSend({
  conversationId,
  responseMessageId,
  userId,
}: {
  conversationId: string;
  responseMessageId: string;
  userId: string;
}) {
  const localize = useLocalize();
  const selectId = useId();
  const [recipient, setRecipient] = useState('');
  const recipients = useQuery(
    [QueryKeys.socialMasterRecipients, userId, conversationId],
    () => dataService.getSocialMasterRecipients(conversationId),
    { retry: false },
  );
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const send = useMutation({
    mutationKey: [MutationKeys.socialMasterSend],
    mutationFn: (recipientAgentId: string) =>
      dataService.sendSocialMasterTurn({ conversationId, responseMessageId, recipientAgentId }),
  });
  if (!agents.data && agents.fetchStatus === 'idle')
    return <p role="alert">{localize('com_social_master_recipients_error')}</p>;
  if (recipients.isLoading || agents.isLoading)
    return <p role="status">{localize('com_social_master_loading')}</p>;
  if (recipients.isError || agents.isError)
    return <p role="alert">{localize('com_social_master_recipients_error')}</p>;
  const options = (recipients.data?.agents ?? []).flatMap(({ agentId }) => {
    const agent = agents.data?.data?.find((entry) => entry.id === agentId);
    return agent?.name ? [{ agentId, name: agent.name }] : [];
  });
  if (!options.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2">
      <label htmlFor={selectId}>{localize('com_social_master_recipient')}</label>
      <select
        id={selectId}
        value={recipient}
        onChange={(event) => {
          setRecipient(event.target.value);
          send.reset();
        }}
      >
        <option value="">{localize('com_social_master_select')}</option>
        {options.map(({ agentId, name }) => (
          <option key={agentId} value={agentId}>
            {name}
          </option>
        ))}
      </select>
      <Button
        disabled={!recipient || send.isLoading || send.data?.status === 'accepted'}
        onClick={() => send.mutate(recipient)}
      >
        {localize('com_social_master_send')}
      </Button>
      {send.isLoading && <span role="status">{localize('com_social_master_sending')}</span>}
      {send.isError && <span role="alert">{localize('com_social_master_failed')}</span>}
      {send.data?.status === 'accepted' && (
        <span role="status">{localize('com_social_master_accepted')}</span>
      )}
      {send.data?.status === 'unknown_delivery' && (
        <span role="status">{localize('com_social_master_unknown')}</span>
      )}
    </div>
  );
}
