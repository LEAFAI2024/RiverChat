import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from '@librechat/client';
import type { LeafTaskMutationRequest, LeafWorkTask } from 'librechat-data-provider';
import { useUpdateLeafTask } from '~/data-provider/Leaf/work';
import InteractionPanel from '~/components/InteractionPanel';
import { SourceFields } from '~/components/Leaf/TaskDetail';
import useLocalize from '~/hooks/useLocalize';

export default function TaskEditor({
  task,
  accountId,
  subtaskId,
  readOnly = false,
  autoOpen = false,
  floating = false,
  onClose,
  onDirtyChange,
}: {
  task: LeafWorkTask;
  accountId: string;
  subtaskId?: number;
  readOnly?: boolean;
  autoOpen?: boolean;
  floating?: boolean;
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [description, setDescription] = useState('');
  const [action, setAction] = useState('');
  const [approval, setApproval] = useState('');
  const [name, setName] = useState('');
  const autoOpened = useRef(false);
  const update = useUpdateLeafTask(accountId, task.group_id, task.task_id);
  const resetUpdate = update.reset;
  const isSubtask = subtaskId !== undefined;
  const inputPrefix = `leaf-task-${task.task_id}-${subtaskId ?? 'task'}`;
  const payload = isSubtask
    ? task.subtasks.find((entry) => entry.subtask_id === subtaskId)?.payload
    : task.task_payload;
  const markDirty = () => {
    setDirty(true);
    onDirtyChange?.(true);
    update.reset();
  };

  const openEditor = useCallback(() => {
    setDirty(false);
    onDirtyChange?.(false);
    setStatus(typeof payload?.status === 'string' ? payload.status : '');
    setPriority(typeof payload?.priority === 'string' ? payload.priority : '');
    setDescription(typeof payload?.description === 'string' ? payload.description : '');
    setAction(typeof payload?.action === 'string' ? payload.action : '');
    setApproval(typeof payload?.approval === 'string' ? payload.approval : '');
    setName(task.name ?? '');
    resetUpdate();
    setOpen(true);
  }, [payload, task.name, resetUpdate, onDirtyChange]);
  const closeEditor = useCallback(() => {
    setOpen(false);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    if (autoOpen && !autoOpened.current) {
      autoOpened.current = true;
      openEditor();
    }
  }, [autoOpen, openEditor]);

  const save = async () => {
    const data: LeafTaskMutationRequest = isSubtask
      ? {
          ...(status ? { status } : {}),
          ...(priority ? { priority } : {}),
          action,
          approval,
        }
      : {
          ...(status ? { status } : {}),
          ...(priority ? { priority } : {}),
          description,
          name,
        };
    try {
      await update.mutateAsync({ ...(isSubtask ? { subtaskId } : {}), data });
      setDirty(false);
      onDirtyChange?.(false);
    } catch {
      // Mutation state renders a safe failure without exposing source details.
    }
  };

  const titleKeys = {
    view: { task: 'com_ui_leaf_task_view', subtask: 'com_ui_leaf_task_view_subtask' },
    edit: { task: 'com_ui_leaf_task_edit', subtask: 'com_ui_leaf_task_edit_subtask' },
  } as const;
  const titleKey = titleKeys[readOnly ? 'view' : 'edit'][isSubtask ? 'subtask' : 'task'];
  const title = localize(titleKey);
  const readOnlyContent = (
    <div className="space-y-4">
      <section className="space-y-2">
        <h3 className="font-medium">{localize('com_ui_leaf_task_name')}</h3>
        <p className="break-words whitespace-pre-wrap">{task.name}</p>
      </section>
      {task.status !== null && (
        <section className="space-y-2">
          <h3 className="font-medium">{localize('com_ui_leaf_tasks_column_status')}</h3>
          <p>{task.status}</p>
        </section>
      )}
      <section className="space-y-2">
        <h3 className="font-medium">{localize('com_ui_leaf_tasks_source_fields')}</h3>
        <SourceFields fields={payload ?? {}} canReadWorkOrders={false} />
      </section>
      {!isSubtask && task.subtasks.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-medium">{localize('com_ui_leaf_tasks_subtasks')}</h3>
          {task.subtasks.map((subtask) => (
            <article key={subtask.subtask_id} className="border-border-light border-t pt-3">
              <h4 className="mb-2 font-medium">
                {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.subtask_id) })}
              </h4>
              <SourceFields fields={subtask.payload} canReadWorkOrders={false} />
            </article>
          ))}
        </section>
      )}
    </div>
  );
  const form = (
    <div className="space-y-4">
      <div className="space-y-1">
        <Label htmlFor={`${inputPrefix}-status`}>
          {localize('com_ui_leaf_tasks_column_status')}
        </Label>
        <select
          id={`${inputPrefix}-status`}
          className="bg-surface-primary border-border-medium w-full rounded-md border p-2"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            markDirty();
          }}
        >
          <option value="">—</option>
          {(isSubtask
            ? ['pending', 'inprogress', 'require_approval', 'completed', 'failed']
            : ['pending', 'inprogress', 'completed', 'failed']
          ).map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${inputPrefix}-priority`}>
          {localize('com_ui_leaf_tasks_column_priority')}
        </Label>
        <select
          id={`${inputPrefix}-priority`}
          className="bg-surface-primary border-border-medium w-full rounded-md border p-2"
          value={priority}
          onChange={(event) => {
            setPriority(event.target.value);
            markDirty();
          }}
        >
          <option value="">—</option>
          {['high', 'medium', 'low'].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      {isSubtask ? (
        <>
          <div className="space-y-1">
            <Label htmlFor={`${inputPrefix}-action`}>{localize('com_ui_leaf_task_action')}</Label>
            <Textarea
              id={`${inputPrefix}-action`}
              rows={4}
              value={action}
              onChange={(event) => {
                setAction(event.target.value);
                markDirty();
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${inputPrefix}-approval`}>
              {localize('com_ui_leaf_task_approval')}
            </Label>
            <select
              id={`${inputPrefix}-approval`}
              className="bg-surface-primary border-border-medium w-full rounded-md border p-2"
              value={approval}
              onChange={(event) => {
                setApproval(event.target.value);
                markDirty();
              }}
            >
              <option value="">—</option>
              {['review', 'approved', 'rejected'].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-1">
            <Label htmlFor={`${inputPrefix}-name`}>{localize('com_ui_leaf_task_name')}</Label>
            <Input
              id={`${inputPrefix}-name`}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                markDirty();
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${inputPrefix}-description`}>
              {localize('com_ui_leaf_task_description')}
            </Label>
            <Textarea
              id={`${inputPrefix}-description`}
              rows={5}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                markDirty();
              }}
            />
          </div>
        </>
      )}
      {update.isError && <p role="alert">{localize('com_ui_leaf_task_update_error')}</p>}
      {update.isSuccess && (
        <p role="status">
          {localize(
            update.data.snapshotRefreshed
              ? 'com_ui_leaf_task_update_success'
              : 'com_ui_leaf_task_update_refresh_pending',
          )}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" className={floating ? 'hidden' : undefined} onClick={closeEditor}>
          {localize('com_ui_cancel')}
        </Button>
        <Button
          variant="submit"
          disabled={update.isLoading || update.isSuccess}
          onClick={() => void save()}
        >
          {localize(update.isLoading ? 'com_ui_saving' : 'com_ui_save')}
        </Button>
      </div>
    </div>
  );

  if (floating) {
    return open ? (
      <InteractionPanel
        title={title}
        target={`${localize(isSubtask ? 'com_ui_leaf_work_type_subtask' : 'com_ui_leaf_work_type_task')} #${subtaskId ?? task.task_id}`}
        onClose={closeEditor}
        dirty={!readOnly && dirty}
      >
        {readOnly ? readOnlyContent : form}
      </InteractionPanel>
    ) : null;
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={openEditor}>
        {title}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl" aria-describedby={undefined}>
          <div className="space-y-4 p-6">
            <DialogTitle>{title}</DialogTitle>
            {readOnly ? readOnlyContent : form}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
