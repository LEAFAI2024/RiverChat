import { useRef, useState } from 'react';
import { PermissionBits } from 'librechat-data-provider';
import { Button, Label, Textarea } from '@librechat/client';
import type { LeafCreateHandoffInput } from 'librechat-data-provider';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import { useCreateHandoff, usePrecreateRecipients } from '~/data-provider/Leaf/precreate';
import { captureLeafSession, isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useLocalize from '~/hooks/useLocalize';

export default function CreateHandoff({
  accountId,
  groupId,
  workOrderId,
}: {
  accountId: string;
  groupId: string;
  workOrderId: string;
}) {
  return (
    <CreateHandoffForm
      key={`${accountId}:${groupId}:${workOrderId}`}
      accountId={accountId}
      groupId={groupId}
      workOrderId={workOrderId}
    />
  );
}

function CreateHandoffForm({
  accountId,
  groupId,
  workOrderId,
}: {
  accountId: string;
  groupId: string;
  workOrderId: string;
}) {
  const localize = useLocalize();
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const [senderAgentId, setSenderAgentId] = useState('');
  const [recipientAgentId, setRecipientAgentId] = useState('');
  const [recipientUserId, setRecipientUserId] = useState('');
  const [instruction, setInstruction] = useState('');
  const markerKey = `leaf:handoff:create-pending:v1:${accountId}:${groupId}:${workOrderId}`;
  const [unreconciled, setUnreconciled] = useState(() => {
    try {
      return sessionStorage.getItem(markerKey) !== null;
    } catch {
      return true;
    }
  });
  const [confirmNew, setConfirmNew] = useState(false);
  const [unreconciledId] = useState(() => {
    try {
      return sessionStorage.getItem(markerKey) || '';
    } catch {
      return '';
    }
  });
  const pending = useRef<LeafCreateHandoffInput | null>(null);
  const pendingSession = useRef<LeafSessionLifetime | null>(null);
  const recipients = usePrecreateRecipients(accountId, groupId, workOrderId, recipientAgentId);
  const create = useCreateHandoff(accountId, groupId, workOrderId);
  const agentRows = !agents.isError && !agents.isFetching && agents.data ? agents.data.data : [];
  const choices =
    !recipients.isError && !recipients.isFetching && recipients.data
      ? recipients.data.recipients
      : [];
  const canSubmit =
    !create.isLoading &&
    !create.isSuccess &&
    !create.isError &&
    !unreconciled &&
    !!senderAgentId &&
    !!recipientAgentId &&
    !!recipientUserId &&
    !!instruction.trim() &&
    instruction.length <= 8000 &&
    agentRows.some((agent) => agent.id === senderAgentId) &&
    agentRows.some((agent) => agent.id === recipientAgentId) &&
    choices.some((candidate) => candidate.userId === recipientUserId);

  const submit = (input: LeafCreateHandoffInput) => {
    create.mutate(input, {
      onSuccess: () => {
        try {
          sessionStorage.removeItem(markerKey);
          setUnreconciled(false);
        } catch {
          setUnreconciled(true);
        }
      },
    });
  };

  return (
    <section className="space-y-3" aria-label={localize('com_ui_wo_handoff_create')}>
      <h2 className="text-lg font-semibold">{localize('com_ui_wo_handoff_create')}</h2>
      <p>{localize('com_ui_wo_handoff_create_scope', { groupId, workOrderId })}</p>
      <p className="text-text-secondary text-sm">{localize('com_ui_wo_handoff_create_only')}</p>
      {unreconciled && !pending.current && (
        <div role="alert" className="space-y-2">
          <p>{localize('com_ui_wo_handoff_reconcile')}</p>
          {unreconciledId && (
            <p>{localize('com_ui_wo_handoff_reconcile_id', { id: unreconciledId })}</p>
          )}
          {confirmNew ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                try {
                  sessionStorage.removeItem(markerKey);
                  setUnreconciled(false);
                  setConfirmNew(false);
                } catch {
                  setUnreconciled(true);
                }
              }}
            >
              {localize('com_ui_wo_handoff_reconcile_confirm')}
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={() => setConfirmNew(true)}>
              {localize('com_ui_wo_handoff_reconcile_start')}
            </Button>
          )}
        </div>
      )}
      {agents.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {agents.isError && <p role="alert">{localize('com_ui_wo_handoff_agents_unavailable')}</p>}
      <div className="space-y-1">
        <Label htmlFor="handoff-sender-agent">{localize('com_ui_wo_handoff_sender_agent')}</Label>
        <select
          id="handoff-sender-agent"
          className="bg-surface-primary text-text-primary border-border-medium rounded border p-2"
          value={senderAgentId}
          disabled={
            create.isLoading || create.isError || create.isSuccess || agentRows.length === 0
          }
          onChange={(event) => setSenderAgentId(event.target.value)}
        >
          <option value="">{localize('com_ui_wo_handoff_select_agent')}</option>
          {agentRows.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name || agent.id}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="handoff-recipient-agent">
          {localize('com_ui_wo_handoff_recipient_agent')}
        </Label>
        <select
          id="handoff-recipient-agent"
          className="bg-surface-primary text-text-primary border-border-medium rounded border p-2"
          value={recipientAgentId}
          disabled={
            create.isLoading || create.isError || create.isSuccess || agentRows.length === 0
          }
          onChange={(event) => {
            setRecipientAgentId(event.target.value);
            setRecipientUserId('');
          }}
        >
          <option value="">{localize('com_ui_wo_handoff_select_agent')}</option>
          {agentRows.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name || agent.id}
            </option>
          ))}
        </select>
      </div>
      {recipientAgentId && recipients.isFetching && (
        <p role="status">{localize('com_ui_loading')}</p>
      )}
      {recipientAgentId && recipients.isError && (
        <div role="alert">
          <p>{localize('com_ui_wo_handoff_recipients_unavailable')}</p>
          <Button type="button" variant="outline" onClick={() => void recipients.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {recipientAgentId && recipients.data && !recipients.isFetching && !recipients.isError && (
        <>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_wo_handoff_recipient_limit')}
          </p>
          {choices.length === 0 && (
            <p role="status">{localize('com_ui_wo_handoff_no_recipients')}</p>
          )}
          {choices.length > 0 && (
            <div className="space-y-1">
              <Label htmlFor="handoff-create-recipient">
                {localize('com_ui_wo_handoff_choose_recipient')}
              </Label>
              <select
                id="handoff-create-recipient"
                className="bg-surface-primary text-text-primary border-border-medium rounded border p-2"
                value={recipientUserId}
                disabled={create.isLoading || create.isError || create.isSuccess}
                onChange={(event) => setRecipientUserId(event.target.value)}
              >
                <option value="">{localize('com_ui_wo_handoff_select_recipient')}</option>
                {choices.map((candidate) => (
                  <option key={candidate.userId} value={candidate.userId}>
                    {localize('com_ui_wo_handoff_recipient_option', {
                      name: candidate.name,
                      id: candidate.leafUserId,
                    })}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}
      <div className="space-y-1">
        <Label htmlFor="handoff-create-instruction">
          {localize('com_ui_wo_handoff_instruction')}
        </Label>
        <Textarea
          id="handoff-create-instruction"
          value={instruction}
          maxLength={8000}
          disabled={create.isLoading || create.isError || create.isSuccess}
          onChange={(event) => setInstruction(event.target.value)}
        />
      </div>
      {create.isError && (
        <div role="alert">
          <p>{localize('com_ui_wo_handoff_create_unconfirmed')}</p>
          <Button
            type="button"
            variant="outline"
            disabled={
              !pending.current ||
              !pendingSession.current ||
              !isLeafSessionCurrent(pendingSession.current)
            }
            onClick={() => {
              if (
                pending.current &&
                pendingSession.current &&
                isLeafSessionCurrent(pendingSession.current)
              )
                submit(pending.current);
            }}
          >
            {localize('com_ui_wo_handoff_retry_same')}
          </Button>
        </div>
      )}
      {create.isSuccess && (
        <p role="status">
          {localize('com_ui_wo_handoff_create_confirmed', { id: create.data.id })}
        </p>
      )}
      <Button
        type="button"
        disabled={!canSubmit}
        onClick={() => {
          if (!canSubmit) return;
          const input = {
            id: crypto.randomUUID(),
            groupId,
            workOrderId,
            senderAgentId,
            recipientAgentId,
            recipientUserId,
            instruction: instruction.trim(),
          };
          try {
            sessionStorage.setItem(markerKey, input.id);
          } catch {
            setUnreconciled(true);
            return;
          }
          pending.current = input;
          pendingSession.current = captureLeafSession(accountId);
          submit(input);
        }}
      >
        {localize('com_ui_wo_handoff_create')}
      </Button>
    </section>
  );
}
