import { useEffect, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import { Check, Pencil, X } from 'lucide-react';
import type { FormEvent } from 'react';
import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { assistantNameAtom } from '~/components/UnifiedSidebar/assistantState';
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
  const [savedName, setSavedName] = useAtom(assistantNameAtom);
  const [isEditing, setIsEditing] = useState(false);
  const [draftName, setDraftName] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const defaultName = localize('com_ui_leaf_assistant');
  const label = savedName.trim() || defaultName;

  useEffect(() => {
    if (isEditing) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    } else if (wasEditing.current) {
      renameButtonRef.current?.focus();
    }
    wasEditing.current = isEditing;
  }, [isEditing]);

  const startEditing = () => {
    setDraftName(savedName.trim() || defaultName);
    setIsEditing(true);
  };

  const saveName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextName = draftName.trim();
    if (!nextName) {
      return;
    }
    setSavedName(nextName === defaultName ? '' : nextName);
    setIsEditing(false);
  };

  return (
    <div className="shrink-0 px-3 pb-1">
      {isEditing ? (
        <form className="flex h-12 items-center gap-1.5" onSubmit={saveName}>
          <AssistantFaceIcon mood={mood} className="size-9 shrink-0 md:size-7" />
          <input
            ref={nameInputRef}
            className="text-text-primary bg-surface-primary border-border-medium focus:border-border-heavy min-w-0 flex-1 rounded-md border px-2 py-1 text-sm outline-none"
            aria-label={localize('com_ui_leaf_assistant_name_placeholder')}
            maxLength={40}
            required
            pattern=".*\S.*"
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setIsEditing(false);
              }
            }}
          />
          <button
            type="submit"
            className="hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
            aria-label={localize('com_ui_leaf_assistant_save_name')}
          >
            <Check className="size-4" aria-hidden="true" />
          </button>
          <button
            ref={renameButtonRef}
            type="button"
            className="hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
            aria-label={localize('com_ui_leaf_assistant_cancel_rename')}
            onClick={() => setIsEditing(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </form>
      ) : (
        <div className="group flex h-12 items-center gap-1 md:h-11">
          <a
            href="/c/new"
            data-testid="primary-assistant-entry"
            aria-label={label}
            onClick={handleNewChatClick}
            className="text-text-primary hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
          >
            <AssistantFaceIcon mood={mood} className="size-9 shrink-0 md:size-7" />
            <span className="truncate">{label}</span>
          </a>
          <button
            type="button"
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 opacity-100 focus-visible:ring-2 focus-visible:outline-none md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
            aria-label={localize('com_ui_rename_leaf_assistant')}
            onClick={startEditing}
          >
            <Pencil className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
