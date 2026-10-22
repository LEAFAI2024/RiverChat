import { useState } from 'react';
import { Button } from '@librechat/client';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { SelectedReference, WorkReference } from './work';
import { referenceKey, workTypeLabel } from './work';
import InteractionPanel from '~/components/InteractionPanel';
import TaskEditor from '~/components/Leaf/TaskEditor';
import { WorkOrderForm } from '~/components/Leaf/WorkOrders';
import { useLeafWorkTask } from '~/data-provider/Leaf/work';
import { useWorkOrderDetail } from '~/data-provider/Leaf/workorders';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import useLocalize from '~/hooks/useLocalize';
import { useWorkSelection } from './context';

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
  const canUpdateTasks = useHasAccess({
    permissionType: PermissionTypes.LEAF_TASKS,
    permission: Permissions.UPDATE,
  });
  if (!canUpdateTasks || !accountId) return null;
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
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: Permissions.READ,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: Permissions.UPDATE,
  });

  if (!canRead || !canUpdate || !accountId) return null;
  if (!active) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => selection?.openForEditing(reference)}
      >
        {localize('com_ui_edit')}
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
  const order = useWorkOrderDetail(accountId, reference.groupId, reference.id);
  const handleDirtyChange = (nextDirty: boolean) => {
    setDirty(nextDirty);
    selection?.setEditorDirty(nextDirty);
  };
  if (order.isLoading) return <span role="status">{localize('com_ui_loading')}</span>;
  if (order.isError || !order.data) {
    return (
      <span className="inline-flex items-center gap-1">
        <span role="alert">{localize('com_ui_wo_read_error')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => void order.refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      </span>
    );
  }
  return (
    <InteractionPanel
      title={localize('com_ui_edit')}
      target={`${localize('com_ui_leaf_work_type_work_order')} #${reference.id}`}
      onClose={onClose}
      dirty={dirty}
    >
      <WorkOrderForm
        key={`${reference.groupId}:${reference.id}`}
        accountId={accountId}
        groupId={reference.groupId}
        order={order.data.order}
        embedded
        onDirtyChange={handleDirtyChange}
      />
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
  const task = useLeafWorkTask(accountId, groupId, taskId);

  if (!active) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => selection?.openForEditing(reference)}
      >
        {localize(
          reference.kind === 'task' ? 'com_ui_leaf_task_edit' : 'com_ui_leaf_task_edit_subtask',
        )}
      </Button>
    );
  }
  if (task.isLoading) return <span role="status">{localize('com_ui_loading')}</span>;
  if (task.isError || !task.data) {
    return (
      <span className="inline-flex items-center gap-1">
        <span role="alert">{localize('com_ui_leaf_work_error')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => void task.refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      </span>
    );
  }
  return (
    <TaskEditor
      task={task.data}
      accountId={accountId}
      subtaskId={reference.kind === 'subtask' ? reference.id : undefined}
      autoOpen
      floating
      onClose={() => selection?.closeEditor()}
      onDirtyChange={(dirty) => selection?.setEditorDirty(dirty)}
    />
  );
}

export default function WorkSelectionTray() {
  const localize = useLocalize();
  const selection = useWorkSelection();
  if (!selection || selection.references.length === 0) return null;
  const accountId = selection.accountId;
  return (
    <div
      className="mx-auto flex max-h-24 w-full max-w-3xl flex-wrap items-center gap-2 overflow-y-auto px-4 py-2 text-sm xl:max-w-4xl"
      role="group"
      aria-label={localize('com_ui_leaf_selected_work_references')}
    >
      <span className="text-text-secondary">
        {localize('com_ui_leaf_selected_work_references')} ({selection.references.length})
      </span>
      {selection.references.map((reference) => (
        <span
          key={referenceKey(reference)}
          className="border-border-medium inline-flex max-w-full items-center rounded-md border"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="max-w-full"
            aria-label={`${localize('com_ui_leaf_remove_reference')}: ${reference.label}`}
            onClick={() => selection.remove(reference)}
          >
            <span className="truncate">
              {reference.kind === 'whatsapp_chat'
                ? `${reference.label} · ${reference.accountId}`
                : `${localize(workTypeLabel(reference))} #${reference.id}`}
            </span>
            <span aria-hidden="true">×</span>
          </Button>
          {isEditableWorkReference(reference) && accountId && (
            <SelectedWorkEditor
              reference={reference}
              accountId={accountId}
              active={selection.activeEditorKey === referenceKey(reference)}
            />
          )}
        </span>
      ))}
      <Button type="button" variant="ghost" size="sm" onClick={selection.clear}>
        {localize('com_ui_leaf_clear_references')}
      </Button>
      {selection.persistenceError && (
        <span role="alert" className="text-text-secondary">
          {localize('com_ui_leaf_reply_recovery_unavailable')}
        </span>
      )}
      {selection.editorChangeBlocked && (
        <span role="status" className="text-text-secondary">
          {localize('com_ui_leaf_work_editor_switch_blocked')}
        </span>
      )}
    </div>
  );
}
