import { Suspense, useState } from 'react';
import { Button } from '@librechat/client';
import type { SelectedReference, WorkReference } from './work';
import { isSharedTaskReference, referenceKey, workTypeLabel } from './work';
import { useWorkOrderDetail } from '~/data-provider/Leaf/workorders';
import { useLeafSystemWorkTask } from '~/data-provider/Leaf/system';
import { WorkOrderForm } from '~/components/Leaf/WorkOrders/lazy';
import InteractionPanel from '~/components/InteractionPanel';
import { useLeafWorkTask } from '~/data-provider/Leaf/work';
import TaskEditor from '~/components/Leaf/TaskEditor';
import { displayReferenceName } from './work';
import useLocalize from '~/hooks/useLocalize';
import { useWorkSelection } from './context';
import WorkReadNotice from './Notice';

type TaskReference = Omit<WorkReference, 'kind'> & { kind: 'task' };
type SubtaskReference = Omit<WorkReference, 'kind' | 'taskId'> & {
  kind: 'subtask';
  taskId: number;
};
type EditableWorkReference = TaskReference | SubtaskReference;
type WorkOrderReference = Omit<WorkReference, 'kind'> & { kind: 'work_order' };
type EditableReference = EditableWorkReference | WorkOrderReference;

function isEditableWorkReference(reference: SelectedReference): reference is EditableReference {
  if (reference.kind === 'whatsapp_chat') return false;
  if (reference.kind === 'task') {
    return true;
  }
  if (reference.kind === 'subtask' && typeof reference.taskId === 'number') {
    return true;
  }
  return reference.kind === 'work_order';
}

function SelectedWorkEditor({
  reference,
  accountId,
  active,
}: {
  reference: EditableReference;
  accountId: string;
  active: boolean;
}) {
  if (reference.kind === 'work_order')
    return <SelectedWorkOrderEditor reference={reference} accountId={accountId} active={active} />;
  if (reference.kind !== 'task' && reference.kind !== 'subtask') return null;
  return <SelectedTaskEditor reference={reference} accountId={accountId} active={active} />;
}

function SelectedTaskEditor({
  reference,
  accountId,
  active,
}: {
  reference: EditableWorkReference;
  accountId: string;
  active: boolean;
}) {
  if (!accountId) return null;
  return (
    <AuthorizedSelectedWorkEditor reference={reference} accountId={accountId} active={active} />
  );
}

function SelectedWorkOrderEditor({
  reference,
  accountId,
  active,
}: {
  reference: WorkOrderReference;
  accountId: string;
  active: boolean;
}) {
  const localize = useLocalize();
  const selection = useWorkSelection();
  if (!accountId) return null;
  if (!active) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`${localize('com_ui_wo_view')} ${localize(workTypeLabel(reference))} #${reference.id}: ${reference.label}`}
        onClick={() => selection?.openForEditing(reference)}
      >
        {localize('com_ui_wo_view')}
      </Button>
    );
  }
  return (
    <RequestedWorkOrderEditor
      reference={reference}
      accountId={accountId}
      onClose={() => selection?.closeEditor()}
    />
  );
}

function RequestedWorkOrderEditor({
  reference,
  accountId,
  onClose,
}: {
  reference: WorkOrderReference;
  accountId: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const selection = useWorkSelection();
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const order = useWorkOrderDetail(accountId, reference.groupId, reference.id);
  const handleDirtyChange = (nextDirty: boolean) => {
    setDirty(nextDirty);
    selection?.setEditorDirty(nextDirty);
  };
  if (order.isLoading) return <span role="status">{localize('com_ui_loading')}</span>;
  if (order.isError || !order.data) {
    return (
      <WorkReadNotice
        key={order.errorUpdatedAt || order.dataUpdatedAt}
        message={localize('com_ui_wo_read_error')}
        onClose={onClose}
        onRetry={() => void order.refetch()}
      />
    );
  }
  return (
    <InteractionPanel
      surfaceKey="work"
      title={localize(editing ? 'com_ui_edit' : 'com_ui_wo_view')}
      target={`${localize('com_ui_leaf_work_type_work_order')} #${reference.id}`}
      onClose={onClose}
      dirty={dirty}
      onAskAI={() =>
        selection?.requestAiAssist(
          localize('com_ui_leaf_work_ai_update_order_prompt', {
            groupId: reference.groupId,
            id: String(reference.id),
          }),
        )
      }
    >
      {!editing && (
        <div className="mb-3 flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
            {localize('com_ui_edit')}
          </Button>
        </div>
      )}
      <Suspense fallback={<span role="status">{localize('com_ui_loading')}</span>}>
        <WorkOrderForm
          key={`${reference.groupId}:${reference.id}`}
          accountId={accountId}
          groupId={reference.groupId}
          order={order.data.order}
          embedded
          readOnly={!editing}
          permitWriteAttempt
          onDirtyChange={handleDirtyChange}
        />
      </Suspense>
    </InteractionPanel>
  );
}

function AuthorizedSelectedWorkEditor({
  reference,
  accountId,
  active,
}: {
  reference: EditableWorkReference;
  accountId: string;
  active: boolean;
}) {
  const localize = useLocalize();
  const selection = useWorkSelection();
  const taskId = reference.kind === 'task' ? reference.id : reference.taskId;
  const groupId = active ? reference.groupId : undefined;
  const shared = isSharedTaskReference(reference);
  const captured = useLeafWorkTask(accountId, shared ? undefined : groupId, taskId);
  const system = useLeafSystemWorkTask(accountId, shared ? groupId : undefined, taskId);
  const task = shared ? system : captured;

  if (!active) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`${localize(reference.kind === 'task' ? 'com_ui_leaf_task_view' : 'com_ui_leaf_task_view_subtask')} ${localize(workTypeLabel(reference))} #${reference.id}: ${reference.label}`}
        onClick={() => selection?.openForEditing(reference)}
      >
        {localize(
          reference.kind === 'task' ? 'com_ui_leaf_task_view' : 'com_ui_leaf_task_view_subtask',
        )}
      </Button>
    );
  }
  if (task.isLoading) return <span role="status">{localize('com_ui_loading')}</span>;
  if (task.isError || !task.data) {
    return (
      <WorkReadNotice
        key={task.errorUpdatedAt || task.dataUpdatedAt}
        message={localize('com_ui_leaf_work_error')}
        onClose={() => selection?.closeEditor()}
        onRetry={() => void task.refetch()}
      />
    );
  }
  return (
    <TaskEditor
      task={task.data}
      accountId={accountId}
      subtaskId={reference.kind === 'subtask' ? reference.id : undefined}
      readOnly
      autoOpen
      floating
      onClose={() => selection?.closeEditor()}
      onDirtyChange={(dirty) => selection?.setEditorDirty(dirty)}
      onAskAI={() =>
        selection?.requestAiAssist(
          localize(
            reference.kind === 'subtask'
              ? 'com_ui_leaf_work_ai_update_subtask_prompt'
              : 'com_ui_leaf_work_ai_update_task_prompt',
            {
              groupId: reference.groupId,
              id: String(reference.id),
              taskId: String(taskId),
            },
          ),
        )
      }
    />
  );
}

export default function WorkSelectionTray() {
  const localize = useLocalize();
  const selection = useWorkSelection();
  if (!selection || (selection.references.length === 0 && !selection.activeEditorReference))
    return null;
  const accountId = selection.accountId;
  return (
    <div
      className="mx-auto w-full max-w-3xl px-4 py-2 text-sm xl:max-w-4xl"
      {...(selection.references.length > 0
        ? {
            role: 'group' as const,
            'aria-label': localize('com_ui_leaf_selected_work_references'),
          }
        : {})}
    >
      <div className="flex max-h-[5.5rem] min-w-0 flex-wrap items-start gap-1 overflow-y-auto pr-1">
        {selection.references.map((reference) => {
          const name = displayReferenceName(reference.label);
          let displayLabel: string;
          if (reference.kind === 'whatsapp_chat') {
            displayLabel = name || localize('com_ui_leaf_search_whatsapp');
          } else if (reference.kind === 'group_user') {
            displayLabel = name || localize('com_ui_leaf_work_type_group_user');
          } else {
            displayLabel = `${localize(workTypeLabel(reference))} #${reference.id}`;
          }
          return (
            <span
              key={referenceKey(reference)}
              className="border-border-medium inline-flex max-w-full shrink-0 items-center rounded-md border"
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="max-w-[min(48vw,18rem)] shrink-0 whitespace-nowrap"
                aria-label={`${localize('com_ui_leaf_remove_reference')}: ${displayLabel}`}
                onClick={() => selection.remove(reference)}
              >
                <span className="truncate">{displayLabel}</span>
                <span aria-hidden="true">×</span>
              </Button>
              {isEditableWorkReference(reference) && accountId && (
                <div className="shrink-0 whitespace-nowrap">
                  <SelectedWorkEditor reference={reference} accountId={accountId} active={false} />
                </div>
              )}
            </span>
          );
        })}
        {selection.references.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            onClick={selection.clear}
          >
            {localize('com_ui_leaf_clear_references')}
          </Button>
        )}
      </div>
      {selection.persistenceError && (
        <span role="alert" className="text-text-secondary mt-1 block text-xs">
          {localize('com_ui_leaf_reply_recovery_unavailable')}
        </span>
      )}
      {selection.editorChangeBlocked && (
        <span role="status" className="text-text-secondary mt-1 block text-xs">
          {localize('com_ui_leaf_work_editor_switch_blocked')}
        </span>
      )}
      {selection.activeEditorReference &&
        accountId &&
        isEditableWorkReference(selection.activeEditorReference) && (
          <SelectedWorkEditor
            key={`${accountId}:${referenceKey(selection.activeEditorReference)}`}
            reference={selection.activeEditorReference}
            accountId={accountId}
            active
          />
        )}
    </div>
  );
}
