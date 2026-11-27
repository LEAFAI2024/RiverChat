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
  openFailed?: boolean;
  sendFailed?: boolean;
  opening?: boolean;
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
  const [openError, setOpenError] = useState(false);
  const lastDelivered = completion.delivered[completion.delivered.length - 1];
  const getTitleKey = () => {
    if (completion.opening) return 'com_ui_whatsapp_share_attachment_opening_title';
    if (completion.sendFailed && completion.delivered.length === 0) {
      return 'com_ui_whatsapp_share_attachment_failed';
    }
    if (completion.pending.length === 0) {
      return 'com_ui_whatsapp_share_attachment_complete';
    }
    return 'com_ui_whatsapp_share_attachment_partial';
  };

  const openLastAgent = async () => {
    if (!lastDelivered) return;
    setOpening(true);
    setOpenError(false);
    try {
      if (lastDelivered.agentId === completion.masterAgentId) {
        window.dispatchEvent(new Event('leaf:open-master'));
      } else if (!(await openSpecialAgent(lastDelivered.agentId))) {
        throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      }
      close();
    } catch {
      setOpenError(true);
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
          <DialogTitle>{localize(getTitleKey())}</DialogTitle>
          <DialogDescription>
            {completion.opening &&
              localize('com_ui_whatsapp_share_attachment_opening_description', {
                names: completion.pending.map((target) => target.name).join(', '),
              })}
            {completion.delivered.length > 0 && (
              <span>
                {localize('com_ui_whatsapp_share_attachment_sent_to', {
                  names: completion.delivered.map((target) => target.name).join(', '),
                })}
              </span>
            )}
            {!completion.opening && completion.pending.length > 0 && (
              <span>
                {' '}
                {localize('com_ui_whatsapp_share_attachment_not_sent_to', {
                  names: completion.pending.map((target) => target.name).join(', '),
                })}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {completion.sendFailed && (
          <p role="alert" className="text-status-error-strong px-6 text-sm">
            {localize('com_ui_whatsapp_share_attachment_agent_read_failed')}
          </p>
        )}
        {completion.openFailed && (
          <p role="alert" className="text-status-error-strong px-6 text-sm">
            {localize('com_ui_whatsapp_share_attachment_open_failed')}
          </p>
        )}
        {openError && (
          <p role="alert" className="text-status-error-strong px-6 text-sm">
            {localize('com_ui_whatsapp_share_attachment_open_failed')}
          </p>
        )}
        <div className="flex justify-end gap-2 p-4">
          <Button variant="ghost" disabled={opening} onClick={close}>
            {localize('com_ui_whatsapp_share_attachment_done')}
          </Button>
          {!completion.opening && lastDelivered && (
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
