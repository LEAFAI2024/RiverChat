import { MessageSquareText } from 'lucide-react';
import { useLocalize } from '~/hooks';

export default function HubMessageSentMark({ output }: { output: string }) {
  const localize = useLocalize();
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    return null;
  }

  if (
    typeof result !== 'object' ||
    result === null ||
    !('success' in result) ||
    result.success !== true ||
    !('status' in result) ||
    result.status !== 'accepted'
  ) {
    return null;
  }

  return (
    <div className="flex items-center gap-3" role="status" aria-live="polite">
      <span
        aria-hidden="true"
        className="border-accent-primary text-accent-primary inline-flex size-8 shrink-0 items-center justify-center rounded-full border-2"
      >
        <MessageSquareText className="size-4" aria-hidden="true" />
      </span>
      <span>{localize('com_social_hub_message_sent')}</span>
    </div>
  );
}
