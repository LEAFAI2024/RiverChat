import { useEffect, useRef, useState } from 'react';
import { useAtom } from 'jotai';
import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import { Check, Pencil, PanelsTopLeft, X } from 'lucide-react';
import type { FormEvent } from 'react';
import type { AssistantFaceMood } from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { assistantNameAtom } from '~/components/UnifiedSidebar/assistantState';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { MasterError, useOpenMaster } from '~/components/Workspace/Master';
import { useWorkspaceSettings } from '~/data-provider/Workspace/hooks';
import Legacy from '~/components/Workspace/Legacy';
import { useLocalize } from '~/hooks';

type PrimaryAssistantProps = {
  onNavigate: () => void;
  mood?: AssistantFaceMood;
  compact?: boolean;
  statusLabel?: string;
};

/** A fixed entry point for the primary LEAF assistant, separate from chat search and history. */
export default function PrimaryAssistant({
  onNavigate,
  mood = 'neutral',
  compact = false,
  statusLabel,
}: PrimaryAssistantProps) {
  const localize = useLocalize();
  const master = useOpenMaster(onNavigate);
  const settings = useWorkspaceSettings();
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

  const opensLegacyChat = settings.isSuccess && settings.data.enabled === false;
  const masterDisabled = master.pending || !settings.isSuccess || !settings.data.enabled;
  const busy = master.pending || settings.isLoading;
  if (compact) {
    return (
      <div className="relative">
        {opensLegacyChat ? (
          <Legacy label={label} mood={mood} onNavigate={onNavigate} iconOnly />
        ) : (
          <Button
            type="button"
            variant="header-action"
            size="icon"
            aria-label={label}
            aria-busy={busy}
            disabled={settings.isError ? settings.isFetching : masterDisabled}
            onClick={settings.isError ? () => void settings.refetch() : master.open}
          >
            <AssistantFaceIcon mood={mood} className="size-7" />
          </Button>
        )}
        {settings.data?.enabled && master.failed && (
          <div className="bg-surface-primary border-border-light absolute end-0 top-full z-30 mt-1 w-56 rounded-md border shadow-lg">
            <MasterError
              retry={master.open}
              pending={master.pending}
              error={master.error}
              onNavigate={onNavigate}
            />
          </div>
        )}
        <span role="status" className="sr-only">
          {settings.isError ? localize('com_ui_workspace_settings_error') : statusLabel}
        </span>
      </div>
    );
  }

  return (
    <div className="shrink-0 px-3 pb-1">
      {isEditing ? (
        <form className="flex h-12 items-center gap-1.5" onSubmit={saveName}>
          <AssistantFaceIcon mood={mood} className="size-7 shrink-0 md:size-9" />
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
          {opensLegacyChat ? (
            <Legacy label={label} mood={mood} onNavigate={onNavigate} />
          ) : (
            <button
              type="button"
              disabled={masterDisabled}
              aria-busy={busy}
              data-testid="primary-assistant-entry"
              aria-label={label}
              onClick={master.open}
              className="text-text-primary hover:bg-surface-nav-hover focus-visible:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
            >
              <AssistantFaceIcon mood={mood} className="size-7 shrink-0 md:size-9" />
              <span className="truncate">{label}</span>
            </button>
          )}
          <Link
            to="/workspace"
            onClick={onNavigate}
            aria-label={localize('com_ui_workspace_title')}
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 focus-visible:ring-2 focus-visible:outline-none"
          >
            <PanelsTopLeft className="size-4" aria-hidden="true" />
          </Link>
          <button
            ref={renameButtonRef}
            type="button"
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-border-heavy rounded-md p-1.5 opacity-100 focus-visible:ring-2 focus-visible:outline-none md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
            aria-label={localize('com_ui_rename_leaf_assistant')}
            onClick={startEditing}
          >
            <Pencil className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {settings.data?.enabled && master.failed && (
        <MasterError
          retry={master.open}
          pending={master.pending}
          error={master.error}
          onNavigate={onNavigate}
        />
      )}
      {settings.isLoading && <p role="status">{localize('com_ui_workspace_loading')}</p>}
      {settings.isError && (
        <div role="alert" className="text-text-primary p-2 text-sm">
          <p>{localize('com_ui_workspace_settings_error')}</p>
          <Button
            variant="outline"
            disabled={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            {localize('com_ui_workspace_retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
