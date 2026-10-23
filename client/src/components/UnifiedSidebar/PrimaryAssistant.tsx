import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useLocalize } from '~/hooks';

type PrimaryAssistantProps = {
  onNavigate: () => void;
  mood?: AssistantFaceMood;
};

/** A fixed entry point for the primary LEAF assistant, separate from chat search and history. */
export default function PrimaryAssistant({ onNavigate, mood = 'neutral' }: PrimaryAssistantProps) {
  const localize = useLocalize();
  const { handleNewChatClick } = useNewChat({ onNewChat: onNavigate });
  const label = localize('com_ui_leaf_assistant');

  return (
    <div className="shrink-0 px-3 pb-1">
      <a
        href="/c/new"
        data-testid="primary-assistant-entry"
        aria-label={label}
        onClick={handleNewChatClick}
        className="text-text-primary hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
      >
        <AssistantFaceIcon mood={mood} className="size-5 shrink-0" />
        <span className="truncate">{label}</span>
      </a>
    </div>
  );
}
