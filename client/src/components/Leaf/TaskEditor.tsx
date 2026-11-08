import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from '@librechat/client';
import type { LeafTaskMutationRequest, LeafTaskEditorValue } from 'librechat-data-provider';
import { useUpdateLeafTask } from '~/data-provider/Leaf/work';
import InteractionPanel from '~/components/InteractionPanel';
import { SourceFields } from '~/components/Leaf/TaskDetail';
import { validateEvidencePhotos } from './evidencePhotos';
import useLocalize from '~/hooks/useLocalize';
import { writeOutcomeUnknown } from './write';
import Draft from './Proposal';

type EvidencePhoto = { id: string; name: string; url: string };

function TaskEvidenceDraft() {
  const localize = useLocalize();
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const photosRef = useRef<EvidencePhoto[]>([]);
  const nextPhotoId = useRef(0);
  const [photos, setPhotos] = useState<EvidencePhoto[]>([]);
  const [photoError, setPhotoError] = useState(false);

  useEffect(() => () => photosRef.current.forEach(({ url }) => URL.revokeObjectURL(url)), []);

  const addPhotos = (files: FileList | null) => {
    if (!files?.length) return;
    const { accepted, rejected } = validateEvidencePhotos(Array.from(files));
    setPhotoError(rejected);
    const added = accepted.map((file) => ({
      id: String(nextPhotoId.current++),
      name: file.name,
      url: URL.createObjectURL(file),
    }));
    const next = [...photos, ...added];
    photosRef.current = next;
    setPhotos(next);
  };

  const removePhoto = (id: string) => {
    const removed = photos.find((photo) => photo.id === id);
    if (removed) URL.revokeObjectURL(removed.url);
    const next = photos.filter((photo) => photo.id !== id);
    photosRef.current = next;
    setPhotos(next);
  };

  return (
    <section aria-label={localize('com_ui_leaf_task_evidence')} className="space-y-3">
      <div>
        <h3 className="font-medium">{localize('com_ui_leaf_task_evidence')}</h3>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_leaf_task_evidence_draft_only')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => photoInput.current?.click()}>
          <ImagePlus size={16} className="mr-2" />
          {localize('com_ui_leaf_task_choose_photos')}
        </Button>
        <Button type="button" variant="outline" onClick={() => cameraInput.current?.click()}>
          <Camera size={16} className="mr-2" />
          {localize('com_ui_leaf_task_take_photo')}
        </Button>
        <input
          ref={photoInput}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          multiple
          aria-label={localize('com_ui_leaf_task_choose_photos')}
          onChange={(event) => {
            addPhotos(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
        <input
          ref={cameraInput}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          capture="environment"
          aria-label={localize('com_ui_leaf_task_take_photo')}
          onChange={(event) => {
            addPhotos(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
      </div>
      {photoError && (
        <p role="alert" className="text-status-error-strong text-sm">
          {localize('com_ui_leaf_task_photo_invalid')}
        </p>
      )}
      {photos.length > 0 && (
        <ul
          className="grid grid-cols-2 gap-3 sm:grid-cols-3"
          aria-label={localize('com_ui_leaf_task_evidence')}
        >
          {photos.map((photo) => (
            <li key={photo.id} className="border-border-medium min-w-0 rounded-md border p-2">
              <img src={photo.url} alt={photo.name} className="h-28 w-full rounded object-cover" />
              <p className="mt-1 truncate text-sm" title={photo.name}>
                {photo.name}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => removePhoto(photo.id)}
              >
                {localize('com_ui_leaf_task_remove_photo', { name: photo.name })}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type TaskEditorProps = {
  task: LeafTaskEditorValue;
  accountId: string;
  subtaskId?: number;
  readOnly?: boolean;
  autoOpen?: boolean;
  floating?: boolean;
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onAskAI?: () => void;
};

export default function TaskEditor(props: TaskEditorProps) {
  return (
    <TaskEditorSurface
      key={`${props.accountId}:${props.task.group_id}:${props.task.task_id}:${props.subtaskId ?? 'task'}`}
      {...props}
    />
  );
}

function TaskEditorSurface({
  task,
  accountId,
  subtaskId,
  readOnly = false,
  autoOpen = false,
  floating = false,
  onClose,
  onDirtyChange,
  onAskAI,
}: TaskEditorProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(!readOnly);
  const [dirty, setDirty] = useState(false);
  const [changed, setChanged] = useState(new Set<keyof LeafTaskMutationRequest>());
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [description, setDescription] = useState('');
  const [action, setAction] = useState('');
  const [approval, setApproval] = useState('');
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const [commentDirty, setCommentDirty] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const autoOpened = useRef(false);
  const saving = useRef(false);
  const update = useUpdateLeafTask(accountId, task.group_id, task.task_id);
  const resetUpdate = update.reset;
  const isSubtask = subtaskId !== undefined;
  const inputPrefix = `leaf-task-${task.task_id}-${subtaskId ?? 'task'}`;
  const payload = isSubtask
    ? task.subtasks.find((entry) => entry.subtask_id === subtaskId)?.payload
    : task.task_payload;
  const markDirty = (field: keyof LeafTaskMutationRequest) => {
    setChanged((current) => new Set([...current, field]));
    setDirty(true);
    onDirtyChange?.(true);
    update.reset();
  };

  const openEditor = useCallback(() => {
    setEditing(!readOnly);
    setDirty(false);
    setChanged(new Set());
    onDirtyChange?.(false);
    setStatus(typeof payload?.status === 'string' ? payload.status : '');
    setPriority(typeof payload?.priority === 'string' ? payload.priority : '');
    setDescription(typeof payload?.description === 'string' ? payload.description : '');
    setAction(typeof payload?.action === 'string' ? payload.action : '');
    setApproval(typeof payload?.approval === 'string' ? payload.approval : '');
    setName(task.name ?? '');
    setComment('');
    setCommentDirty(false);
    resetUpdate();
    setOpen(true);
  }, [payload, task.name, resetUpdate, onDirtyChange, readOnly]);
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

  useEffect(() => {
    if (!open || dirty || update.isSuccess) return;
    setStatus(typeof payload?.status === 'string' ? payload.status : '');
    setPriority(typeof payload?.priority === 'string' ? payload.priority : '');
    setDescription(typeof payload?.description === 'string' ? payload.description : '');
    setAction(typeof payload?.action === 'string' ? payload.action : '');
    setApproval(typeof payload?.approval === 'string' ? payload.approval : '');
    setName(task.name ?? '');
  }, [open, dirty, payload, task.name, update.isSuccess]);

  const save = async () => {
    if (
      saving.current ||
      update.isLoading ||
      update.isSuccess ||
      outcomeUnknown ||
      !dirty ||
      !payload
    )
      return;
    const data: LeafTaskMutationRequest = isSubtask
      ? {
          ...(changed.has('status') ? { status } : {}),
          ...(changed.has('priority') ? { priority } : {}),
          ...(changed.has('action') ? { action } : {}),
          ...(changed.has('approval') ? { approval } : {}),
        }
      : {
          ...(changed.has('status') ? { status } : {}),
          ...(changed.has('priority') ? { priority } : {}),
          ...(changed.has('description') ? { description } : {}),
          ...(changed.has('name') ? { name } : {}),
        };
    saving.current = true;
    try {
      await update.mutateAsync({ ...(isSubtask ? { subtaskId } : {}), data });
      setDirty(false);
      setChanged(new Set());
      onDirtyChange?.(commentDirty);
    } catch (error) {
      setOutcomeUnknown(writeOutcomeUnknown(error));
    } finally {
      saving.current = false;
    }
  };

  const titleKeys = {
    view: { task: 'com_ui_leaf_task_view', subtask: 'com_ui_leaf_task_view_subtask' },
    edit: { task: 'com_ui_leaf_task_edit', subtask: 'com_ui_leaf_task_edit_subtask' },
  } as const;
  const titleKey = titleKeys[editing ? 'edit' : 'view'][isSubtask ? 'subtask' : 'task'];
  const title = localize(titleKey);
  const sourceStatus = payload?.status;
  const readOnlyContent = (
    <div className="space-y-4">
      <section className="border-border-medium space-y-3 rounded-lg border p-4">
        <h3 className="font-medium">{localize('com_ui_leaf_task_name')}</h3>
        <p className="break-words whitespace-pre-wrap">{task.name}</p>
        {isSubtask && typeof payload?.action === 'string' && (
          <p className="break-words whitespace-pre-wrap">{payload.action}</p>
        )}
        {!isSubtask && typeof payload?.description === 'string' && (
          <p className="break-words whitespace-pre-wrap">{payload.description}</p>
        )}
      </section>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(
          [
            { label: 'com_ui_leaf_tasks_column_status', value: sourceStatus },
            { label: 'com_ui_leaf_tasks_column_priority', value: payload?.priority },
          ] as const
        ).map(({ label, value }) =>
          typeof value === 'string' && value !== '' ? (
            <section key={label} className="border-border-medium space-y-2 rounded-lg border p-4">
              <h3 className="text-text-secondary text-sm font-medium">{localize(label)}</h3>
              <p className="bg-surface-secondary inline-block rounded-full border px-3 py-1 text-sm">
                {value}
              </p>
            </section>
          ) : null,
        )}
      </div>
      <details className="border-border-light rounded-md border p-3">
        <summary className="text-text-secondary cursor-pointer text-sm font-medium">
          {localize('com_ui_leaf_tasks_more_source_fields')}
        </summary>
        <div className="mt-3 space-y-4">
          <SourceFields fields={payload ?? {}} canReadWorkOrders={false} />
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
      </details>
    </div>
  );
  const form = (
    <fieldset
      disabled={update.isLoading || update.isSuccess || outcomeUnknown || !payload}
      className="space-y-4"
    >
      <Draft
        target={
          isSubtask
            ? { kind: 'subtask', groupId: task.group_id, id: subtaskId, taskId: task.task_id }
            : { kind: 'task', groupId: task.group_id, id: task.task_id }
        }
        disabled={update.isLoading || update.isSuccess || outcomeUnknown || !payload}
        onApply={(fields) => {
          if (fields.status !== undefined) {
            setStatus(fields.status);
            markDirty('status');
          }
          if (fields.priority !== undefined) {
            setPriority(fields.priority);
            markDirty('priority');
          }
          if (fields.name !== undefined) {
            setName(fields.name);
            markDirty('name');
          }
          if (fields.description !== undefined) {
            setDescription(fields.description);
            markDirty('description');
          }
          if (fields.action !== undefined) {
            setAction(fields.action);
            markDirty('action');
          }
          if (fields.approval !== undefined) {
            setApproval(fields.approval);
            markDirty('approval');
          }
          if (fields.comment !== undefined) {
            setComment(fields.comment);
            setCommentDirty(true);
            onDirtyChange?.(true);
          }
        }}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
              markDirty('status');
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
              markDirty('priority');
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
                markDirty('action');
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
                markDirty('approval');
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
                markDirty('name');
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
                markDirty('description');
              }}
            />
          </div>
        </>
      )}
      <div className="space-y-1">
        <Label htmlFor={`${inputPrefix}-comment`}>{localize('com_ui_wo_comment')}</Label>
        <Textarea
          id={`${inputPrefix}-comment`}
          rows={3}
          value={comment}
          onChange={(event) => {
            setComment(event.target.value);
            setCommentDirty(true);
            onDirtyChange?.(true);
          }}
        />
        {(commentDirty || comment.trim() !== '') && (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_task_remark_draft_only')}
          </p>
        )}
      </div>
      <TaskEvidenceDraft />
      {(update.isError || outcomeUnknown) && (
        <p role="alert">
          {localize(
            outcomeUnknown ? 'com_ui_leaf_task_update_unknown' : 'com_ui_leaf_task_update_error',
          )}
        </p>
      )}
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
          disabled={!dirty || update.isLoading || update.isSuccess || outcomeUnknown || !payload}
          onClick={() => void save()}
        >
          {localize(update.isLoading ? 'com_ui_saving' : 'com_ui_save')}
        </Button>
      </div>
    </fieldset>
  );

  let content = form;
  if (!payload) content = <p role="alert">{localize('com_ui_leaf_work_error')}</p>;
  else if (!editing)
    content = (
      <div className="space-y-3">
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
            {localize('com_ui_edit')}
          </Button>
        </div>
        {readOnlyContent}
      </div>
    );

  if (floating) {
    return open ? (
      <InteractionPanel
        surfaceKey="work"
        title={title}
        target={`${localize(isSubtask ? 'com_ui_leaf_work_type_subtask' : 'com_ui_leaf_work_type_task')} #${subtaskId ?? task.task_id}`}
        onClose={closeEditor}
        dirty={editing && dirty}
        onAskAI={onAskAI}
      >
        {content}
      </InteractionPanel>
    ) : null;
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={openEditor}>
        {title}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] w-[min(34rem,calc(100vw-2rem))] max-w-none overflow-y-auto p-0"
          aria-describedby={undefined}
        >
          <div className="space-y-4 p-5">
            <DialogTitle>{title}</DialogTitle>
            {content}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
