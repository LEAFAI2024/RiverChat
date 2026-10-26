import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Textarea } from '@librechat/client';
import type { WorkspaceConversation } from 'librechat-data-provider';
import {
  useWorkspaceDescription,
  useWorkspaceDispatch,
  useWorkspaceMaster,
  useWorkspacePreparation,
} from '~/data-provider/Workspace/hooks';
import { workspaceDispatchRejected } from '~/data-provider/Workspace/rejection';
import useLocalize from '~/hooks/useLocalize';
import { MasterFailure } from './Master';

export default function Window({
  window: item,
  maxDescriptionLength,
  maxDispatchLength,
  masterAgentConfigured,
}: {
  window: WorkspaceConversation;
  maxDescriptionLength: number;
  maxDispatchLength: number;
  masterAgentConfigured: boolean;
}) {
  const localize = useLocalize();
  const [description, setDescription] = useState(item.description);
  const [revision, setRevision] = useState(item.descriptionRevision);
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [preparedWindow, setPreparedWindow] = useState<WorkspaceConversation | null>(null);
  const currentWindow =
    preparedWindow && preparedWindow.descriptionRevision > item.descriptionRevision
      ? preparedWindow
      : item;
  const save = useWorkspaceDescription();
  const master = useWorkspaceMaster();
  const dispatch = useWorkspaceDispatch();
  const preparation = useWorkspacePreparation();
  const request = useRef<Parameters<typeof dispatch.mutate>[0] | null>(null);
  const busy = save.isLoading || master.isLoading || dispatch.isLoading || preparation.isLoading;
  const rejected = dispatch.isError && workspaceDispatchRejected(dispatch.error);
  const dispatchWork = () => {
    if (
      busy ||
      rejected ||
      item.isMaster ||
      !instruction.trim() ||
      instruction.length > maxDispatchLength ||
      !masterAgentConfigured ||
      editing ||
      dispatch.isSuccess
    )
      return;
    // Preserve the exact request after an uncertain network result, including its deduplication ID.
    if (request.current) {
      dispatch.mutate(request.current);
      return;
    }
    preparation.reset();
    const clientRequestId = crypto.randomUUID();
    master.mutate(undefined, {
      onSuccess: ({ conversation }) => {
        request.current = {
          sourceConversationId: conversation.conversationId,
          targetConversationId: item.conversationId,
          descriptionRevision: currentWindow.descriptionRevision,
          instruction: instruction.trim(),
          clientRequestId,
        };
        dispatch.mutate(request.current);
      },
    });
  };

  return (
    <li className="border-border-light space-y-3 border-b py-5">
      <h2 className="text-lg font-semibold">
        <Link className="underline" to={`/c/${encodeURIComponent(item.conversationId)}`}>
          {currentWindow.title}
        </Link>
      </h2>
      <dl className="text-text-secondary flex flex-wrap gap-4 text-sm">
        <div>
          <dt>{localize('com_ui_workspace_project')}</dt>
          <dd>{currentWindow.projectId ?? localize('com_ui_workspace_no_project')}</dd>
        </div>
        <div>
          <dt>{localize('com_ui_workspace_role')}</dt>
          <dd>
            {localize(
              currentWindow.isMaster ? 'com_ui_workspace_master' : 'com_ui_workspace_window',
            )}
          </dd>
        </div>
      </dl>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || description.length > maxDescriptionLength) return;
            save.mutate(
              { conversationId: item.conversationId, description, revision },
              {
                onSuccess: ({ conversation }) => {
                  setEditing(false);
                  setPreparedWindow(conversation);
                },
              },
            );
          }}
          className="space-y-2"
        >
          <label className="block" htmlFor={`description-${item.conversationId}`}>
            {localize('com_ui_workspace_description')}
          </label>
          <Textarea
            id={`description-${item.conversationId}`}
            aria-describedby={`purpose-help-${item.conversationId}`}
            value={description}
            maxLength={maxDescriptionLength}
            disabled={busy}
            onChange={(event) => setDescription(event.target.value)}
          />
          <p id={`purpose-help-${item.conversationId}`} className="text-text-secondary text-sm">
            {localize('com_ui_workspace_purpose_help')}
          </p>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {localize('com_ui_workspace_save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                save.reset();
              }}
            >
              {localize('com_ui_workspace_cancel')}
            </Button>
          </div>
          {save.isError && <p role="alert">{localize('com_ui_workspace_save_error')}</p>}
        </form>
      ) : (
        <div className="space-y-2">
          <p className="whitespace-pre-wrap">
            {currentWindow.description || localize('com_ui_workspace_no_description')}
          </p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setDescription(currentWindow.description);
              setRevision(currentWindow.descriptionRevision);
              setEditing(true);
            }}
          >
            {localize('com_ui_workspace_edit')}
          </Button>
        </div>
      )}
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          dispatchWork();
        }}
      >
        <label className="block" htmlFor={`instruction-${item.conversationId}`}>
          {localize('com_ui_workspace_instruction')}
        </label>
        <Textarea
          id={`instruction-${item.conversationId}`}
          value={instruction}
          maxLength={maxDispatchLength}
          disabled={busy || !!request.current}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={
              busy ||
              rejected ||
              item.isMaster ||
              editing ||
              !instruction.trim() ||
              instruction.length > maxDispatchLength ||
              !masterAgentConfigured ||
              dispatch.isSuccess
            }
          >
            {localize(
              dispatch.isError || master.isError
                ? 'com_ui_workspace_retry'
                : 'com_ui_workspace_dispatch',
            )}
          </Button>
          {rejected && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                const failedRequest = request.current;
                if (!failedRequest || busy) return;
                preparation.mutate(item.conversationId, {
                  onSuccess: (conversation) => {
                    if (request.current !== failedRequest) return;
                    setPreparedWindow(conversation);
                    request.current = null;
                    dispatch.reset();
                    master.reset();
                  },
                });
              }}
            >
              {localize('com_ui_workspace_reprepare')}
            </Button>
          )}
          {dispatch.isSuccess && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                request.current = null;
                dispatch.reset();
                master.reset();
                preparation.reset();
                setInstruction('');
              }}
            >
              {localize('com_ui_workspace_another')}
            </Button>
          )}
        </div>
        {busy && <p role="status">{localize('com_ui_workspace_pending')}</p>}
        {item.isMaster && <p>{localize('com_ui_workspace_master_target')}</p>}
        {master.isError && (
          <div role="alert">
            <MasterFailure error={master.error} />
          </div>
        )}
        {dispatch.isError && (
          <p role="alert">
            {localize(
              rejected ? 'com_ui_workspace_dispatch_rejected' : 'com_ui_workspace_dispatch_error',
            )}
          </p>
        )}
        {preparation.isError && <p role="alert">{localize('com_ui_workspace_reprepare_error')}</p>}
        {dispatch.data && (
          <div role="status" className="space-y-1">
            <p>
              {localize('com_ui_workspace_receipt', { id: dispatch.data.receipt.queuedTurnId })}
            </p>
            <p>{localize(`com_ui_workspace_status_${dispatch.data.receipt.status}`)}</p>
            <p>{localize('com_ui_workspace_queue_notice')}</p>
            <Link
              className="underline"
              to={`/c/${encodeURIComponent(dispatch.data.conversationId)}`}
            >
              {localize('com_ui_workspace_open_target')}
            </Link>
          </div>
        )}
      </form>
    </li>
  );
}
