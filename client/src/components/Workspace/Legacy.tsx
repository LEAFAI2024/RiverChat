import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import useNewChat from '~/hooks/Conversations/useNewChat';

/** Mounted only when the server explicitly disables Workspace. */
export default function Legacy({
  label,
  mood,
  onNavigate,
  iconOnly = false,
}: {
  label: string;
  mood: AssistantFaceMood;
  onNavigate: () => void;
  iconOnly?: boolean;
}) {
  const { handleNewChatClick } = useNewChat({ onNewChat: onNavigate });
  return (
    <a
      href="/c/new"
      data-testid="primary-assistant-entry"
      aria-label={label}
      onClick={handleNewChatClick}
      className={
        iconOnly
          ? 'hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex size-10 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none'
          : 'text-text-primary hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none'
      }
    >
      <AssistantFaceIcon
        mood={mood}
        className={iconOnly ? 'size-7' : 'size-9 shrink-0 md:size-7'}
      />
      {!iconOnly && <span className="truncate">{label}</span>}
    </a>
  );
}
