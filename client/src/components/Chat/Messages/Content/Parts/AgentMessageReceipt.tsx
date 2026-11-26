import type {
  AgentMessageReceiptData,
  AgentMessageReceiptState,
} from './agentMessageReceiptParser';
import { useLocalize } from '~/hooks';

export type {
  AgentMessageReceiptData,
  AgentMessageReceiptState,
} from './agentMessageReceiptParser';

const statusKeys = {
  pending: 'com_ui_agent_message_sending',
  accepted: 'com_ui_agent_message_accepted',
  not_sent: 'com_ui_agent_message_not_sent',
  unknown: 'com_ui_agent_message_unknown',
  unverified: 'com_ui_agent_message_unverified',
} as const satisfies Record<AgentMessageReceiptState, string>;

export function AgentMessageReceipt({ receipt }: { receipt: AgentMessageReceiptData }) {
  const localize = useLocalize();
  return (
    <div className="border-border-light bg-surface-secondary my-2 max-w-full rounded-lg border px-3 py-2 text-sm">
      {receipt.recipient != null && (
        <div className="text-text-secondary mb-1">
          {localize('com_ui_agent_message_recipient', { recipient: receipt.recipient })}
        </div>
      )}
      {receipt.message != null && (
        <div className="text-text-primary break-words whitespace-pre-wrap">{receipt.message}</div>
      )}
      <div
        role="status"
        aria-live={receipt.state === 'pending' ? 'polite' : undefined}
        className="text-text-secondary mt-1"
      >
        {localize(statusKeys[receipt.state])}
      </div>
    </div>
  );
}

export default AgentMessageReceipt;
