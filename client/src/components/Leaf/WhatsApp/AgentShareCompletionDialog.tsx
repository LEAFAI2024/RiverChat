import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@librechat/client';
import type { WhatsAppAgentShareTarget } from '~/data-provider/Leaf/whatsappAgentShare';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import useLocalize from '~/hooks/useLocalize';

type ShareCompletion = {
  accountId: string;
  chatId: string;
  returnTo: string;
  delivered: Pick<WhatsAppAgentShareTarget, 'agentId' | 'name'>[];
  pending: Pick<WhatsAppAgentShareTarget, 'agentId' | 'name'>[];
  masterAgentId?: string;
  openError?: string;
};

export default function AgentShareCompletionDialog({
  completion,
  close,
}: {
  completion: ShareCompletion;
  close: () => void;
}) {
  const localize = useLocalize();
  const openSpecialAgent = useSpecialAgent();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  const lastDelivered = completion.delivered[completion.delivered.length - 1];

  const openLastAgent = async () => {
    if (!lastDelivered) return;
    setOpening(true);
    setError(undefined);
    try {
      if (lastDelivered.agentId === completion.masterAgentId) {
        window.dispatchEvent(new Event('leaf:open-master'));
      } else if (!(await openSpecialAgent(lastDelivered.agentId))) {
        throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      }
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
    } finally {
      setOpening(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !opening) close();
      }}
    >
      <DialogContent showCloseButton={false} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {localize(
              completion.pending.length === 0
                ? 'com_ui_whatsapp_share_attachment_complete'
                : 'com_ui_whatsapp_share_attachment_partial',
            )}
          </DialogTitle>
          <DialogDescription>
            {completion.delivered.length > 0 && (
              <span>
                {localize('com_ui_whatsapp_share_attachment_sent_to', {
                  names: completion.delivered.map((target) => target.name).join(', '),
                })}
              </span>
            )}
            {completion.pending.length > 0 && (
              <span>
                {' '}
                {localize('com_ui_whatsapp_share_attachment_not_sent_to', {
                  names: completion.pending.map((target) => target.name).join(', '),
                })}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {completion.openError && (
          <p role="alert" className="text-status-error-strong px-6 text-sm">
            {localize('com_ui_whatsapp_share_attachment_open_failed', {
              reason: completion.openError,
            })}
          </p>
        )}
        {error && (
          <p role="alert" className="text-status-error-strong px-6 text-sm">
            {localize('com_ui_whatsapp_share_attachment_open_failed', { reason: error })}
          </p>
        )}
        <div className="flex justify-end gap-2 p-4">
          <Button variant="ghost" disabled={opening} onClick={close}>
            {localize('com_ui_whatsapp_share_attachment_done')}
          </Button>
          {lastDelivered && (
            <Button disabled={opening} onClick={() => void openLastAgent()}>
              {localize(
                opening
                  ? 'com_ui_whatsapp_share_attachment_opening'
                  : 'com_ui_whatsapp_share_attachment_open_last',
                { name: lastDelivered.name },
              )}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
