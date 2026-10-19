import { Link } from 'react-router-dom';
import { Checkbox } from '@librechat/client';
import type { SelectedReference, WorkReference } from './work';
import {
  MAX_WHATSAPP_REPLY_RECIPIENTS,
  referenceKey,
  referencesFromTool,
  workTypeLabel,
} from './work';
import useLocalize from '~/hooks/useLocalize';
import { useWorkSelection } from './context';

function uniqueReferences(references: SelectedReference[]): SelectedReference[] {
  const byKey = new Map<string, SelectedReference>();
  const conflictingKeys = new Set<string>();

  for (const reference of references) {
    const key = referenceKey(reference);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, reference);
    } else if (JSON.stringify(existing) !== JSON.stringify(reference)) {
      conflictingKeys.add(key);
    }
  }

  return [...byKey.entries()]
    .filter(([key]) => !conflictingKeys.has(key))
    .map(([, reference]) => reference);
}

function detailsPathFor(reference: SelectedReference): string | undefined {
  switch (reference.kind) {
    case 'task':
      return `/tasks/${encodeURIComponent(reference.groupId)}/${reference.id}`;
    case 'subtask':
      return `/tasks/${encodeURIComponent(reference.groupId)}/${reference.taskId}?subtask=${reference.id}`;
    case 'work_order':
      return `/work-orders/${encodeURIComponent(reference.groupId)}/${reference.id}`;
    default:
      return undefined;
  }
}

export default function WorkSelectionResults({
  name,
  output,
}: {
  name: string;
  output?: string | null;
}) {
  const localize = useLocalize();
  const selection = useWorkSelection();
  if (!selection) return null;
  const references = uniqueReferences(referencesFromTool(name, output));
  if (references.length === 0) return null;
  const whatsappRecipientCount = selection.references.filter(
    (item) => item.kind === 'whatsapp_chat',
  ).length;
  const whatsappRecipientLimitReached = whatsappRecipientCount >= MAX_WHATSAPP_REPLY_RECIPIENTS;
  return (
    <fieldset className="border-border-light min-w-0 space-y-2 border-t pt-3">
      <legend className="text-text-secondary text-xs font-medium">
        {localize('com_ui_leaf_select_work_references')}
      </legend>
      {whatsappRecipientLimitReached && (
        <p role="status" className="text-text-secondary text-xs">
          {localize('com_ui_leaf_whatsapp_recipient_limit', {
            count: MAX_WHATSAPP_REPLY_RECIPIENTS,
          })}
        </p>
      )}
      {references.map((reference) => {
        const key = referenceKey(reference);
        const checked = selection.references.some((item) => referenceKey(item) === key);
        const firstWork = selection.references.find(
          (item): item is WorkReference => item.kind !== 'whatsapp_chat',
        );
        const anotherGroup =
          reference.kind !== 'whatsapp_chat' &&
          firstWork !== undefined &&
          firstWork.groupId !== reference.groupId;
        const firstChat = selection.references.find((item) => item.kind === 'whatsapp_chat');
        const anotherAccount =
          reference.kind === 'whatsapp_chat' &&
          firstChat?.kind === 'whatsapp_chat' &&
          firstChat.accountId !== reference.accountId;
        const recipientLimitReached =
          reference.kind === 'whatsapp_chat' && !checked && whatsappRecipientLimitReached;
        const detailsPath = detailsPathFor(reference);
        return (
          <div
            key={key}
            className="text-text-primary flex min-w-0 items-start justify-between gap-2 text-sm"
          >
            <label className="flex min-w-0 items-start gap-2">
              <Checkbox
                checked={checked}
                disabled={anotherGroup || anotherAccount || recipientLimitReached}
                onCheckedChange={() => selection.toggle(reference)}
                aria-label={
                  reference.kind === 'whatsapp_chat'
                    ? `${reference.label}, account ${reference.accountId}, chat ${reference.chatId}`
                    : `${localize(workTypeLabel(reference))} #${reference.id}`
                }
              />
              <span className="min-w-0 break-words">
                {reference.kind === 'whatsapp_chat'
                  ? reference.label
                  : `${localize(workTypeLabel(reference))} #${reference.id}: ${reference.label}`}
                {reference.kind === 'whatsapp_chat' ? (
                  <span className="text-text-secondary block text-xs">
                    {localize('com_ui_leaf_whatsapp_account', { id: reference.accountId })} ·{' '}
                    {localize('com_ui_leaf_whatsapp_chat', { id: reference.chatId })}
                  </span>
                ) : (
                  <> · {localize('com_ui_leaf_group_id', { id: reference.groupId })}</>
                )}
              </span>
            </label>
            {detailsPath && (
              <Link to={detailsPath} className="text-text-secondary shrink-0 underline">
                {localize('com_ui_details')}
              </Link>
            )}
            {!detailsPath && reference.kind !== 'whatsapp_chat' && (
              <details className="text-text-secondary shrink-0 text-xs">
                <summary className="cursor-pointer underline">
                  {localize('com_ui_contacts_source_details')}
                </summary>
                <p>{localize('com_ui_leaf_group_id', { id: reference.groupId })}</p>
                <p>ID {reference.id}</p>
                {reference.houseId && (
                  <p>{localize('com_ui_leaf_house_id', { id: reference.houseId })}</p>
                )}
              </details>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
