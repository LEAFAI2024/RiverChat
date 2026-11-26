export type AgentMessageReceiptState =
  | 'pending'
  | 'accepted'
  | 'not_sent'
  | 'unknown'
  | 'unverified';

export type AgentMessageReceiptData = {
  state: AgentMessageReceiptState;
  message?: string;
  recipient?: string;
};

type ToolCall = {
  name?: unknown;
  args?: unknown;
  output?: unknown;
  runStepStatus?: unknown;
};

/** Read only the finalized server tool result; streamed arguments are never a receipt. */
export function getAgentMessageReceipt(
  toolCall: ToolCall,
  isSubmitting: boolean,
  isUserSubmitted: boolean | undefined,
): AgentMessageReceiptData {
  if (isUserSubmitted !== false || toolCall.name !== 'send_agent_message') {
    return { state: 'unverified' };
  }
  const completed = toolCall.runStepStatus === 'completed';
  const unconfirmedHistory = !isSubmitting && toolCall.runStepStatus === 'running';
  if (
    (!completed && !unconfirmedHistory) ||
    typeof toolCall.args !== 'string' ||
    typeof toolCall.output !== 'string'
  ) {
    return { state: isSubmitting ? 'pending' : 'unverified' };
  }

  let args: unknown;
  let output: unknown;
  try {
    args = JSON.parse(toolCall.args);
    output = JSON.parse(toolCall.output);
  } catch {
    return { state: 'unverified' };
  }

  if (
    args == null ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    output == null ||
    typeof output !== 'object' ||
    Array.isArray(output)
  ) {
    return { state: 'unverified' };
  }
  const message = (args as { message?: unknown }).message;
  const recipient = (args as { recipient?: unknown }).recipient;
  const status = (output as { status?: unknown }).status;
  const code = (output as { code?: unknown }).code;
  if (!completed && (status !== 'unknown' || code !== 'SEND_OUTCOME_UNCONFIRMED')) {
    return { state: 'unverified' };
  }
  if (
    typeof message !== 'string' ||
    message.trim().length === 0 ||
    typeof recipient !== 'string' ||
    recipient.trim().length === 0 ||
    Object.keys(args).some((key) => key !== 'recipient' && key !== 'message')
  ) {
    return { state: 'unverified' };
  }
  if (status !== 'accepted' && status !== 'not_sent' && status !== 'unknown') {
    return { state: 'unverified' };
  }

  return { state: status, message, recipient: recipient.trim() };
}
