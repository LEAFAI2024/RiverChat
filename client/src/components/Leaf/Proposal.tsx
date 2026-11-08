import { useState } from 'react';
import { Button } from '@librechat/client';
import type { DraftTarget, WorkDraft } from './draft';
import { useWorkSelection } from '~/components/Chat/Selection/context';
import useLocalize from '~/hooks/useLocalize';
import { findWorkDraft } from './draft';

export default function Proposal({
  target,
  onApply,
  disabled,
}: {
  target: DraftTarget;
  onApply: (fields: WorkDraft['fields']) => void;
  disabled?: boolean;
}) {
  const localize = useLocalize();
  const selection = useWorkSelection();
  const [applied, setApplied] = useState<string | null>(null);
  const draft = findWorkDraft(selection?.workDraftMessages ?? [], target);
  if (!draft || draft.messageId === applied) return null;
  const labels = {
    name: 'com_ui_leaf_task_name',
    title: 'com_ui_leaf_task_name',
    description: 'com_ui_leaf_task_description',
    content: 'com_ui_leaf_task_description',
    comment: 'com_ui_wo_comment',
    action: 'com_ui_leaf_task_action',
    approval: 'com_ui_leaf_task_approval',
    priority: 'com_ui_leaf_tasks_column_priority',
    status: 'com_ui_leaf_tasks_column_status',
    date: 'com_ui_wo_start',
    due_date: 'com_ui_wo_due',
  } as const;
  const fields: Array<keyof WorkDraft['fields']> = [
    'name',
    'title',
    'description',
    'content',
    'comment',
    'action',
    'approval',
    'priority',
    'status',
    'date',
    'due_date',
  ];
  return (
    <section className="border-border-medium space-y-3 rounded-lg border p-4">
      <p className="text-sm">{localize('com_ui_leaf_work_draft_review')}</p>
      <dl className="space-y-2">
        {fields
          .filter((field) => draft.fields[field] !== undefined)
          .map((field) => (
            <div key={field}>
              <dt className="text-text-secondary text-xs">{localize(labels[field])}</dt>
              <dd className="text-sm break-words whitespace-pre-wrap">
                {draft.fields[field] === ''
                  ? localize('com_ui_leaf_work_draft_clear')
                  : draft.fields[field]}
              </dd>
            </div>
          ))}
      </dl>
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          onApply(draft.fields);
          setApplied(draft.messageId);
        }}
      >
        {localize('com_ui_leaf_work_draft_apply')}
      </Button>
    </section>
  );
}
