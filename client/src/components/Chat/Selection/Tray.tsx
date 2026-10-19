import { Button } from '@librechat/client';
import { referenceKey, workTypeLabel } from './work';
import useLocalize from '~/hooks/useLocalize';
import { useWorkSelection } from './context';

export default function WorkSelectionTray() {
  const localize = useLocalize();
  const selection = useWorkSelection();
  if (!selection || selection.references.length === 0) return null;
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
        <Button
          key={referenceKey(reference)}
          type="button"
          variant="outline"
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
      ))}
      <Button type="button" variant="ghost" size="sm" onClick={selection.clear}>
        {localize('com_ui_leaf_clear_references')}
      </Button>
      {selection.persistenceError && (
        <span role="alert" className="text-text-secondary">
          {localize('com_ui_leaf_reply_recovery_unavailable')}
        </span>
      )}
    </div>
  );
}
