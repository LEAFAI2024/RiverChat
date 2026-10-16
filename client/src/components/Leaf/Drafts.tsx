import { useState } from 'react';
import { Button, Label, Textarea, Dialog, DialogContent, DialogTitle } from '@librechat/client';
import type { LeafRoom } from 'librechat-data-provider';
import { useLeafDrafts } from '~/data-provider/Leaf';
import useLocalize from '~/hooks/useLocalize';
import { formatDisplayDateTime } from '~/utils/date';

export default function Drafts({
  accountId,
  room,
  ready,
  open,
  onOpenChange,
}: {
  accountId: string;
  room: LeafRoom | null;
  ready: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const [text, setText] = useState('');
  const { saved, pending, save, upload } = useLeafDrafts(accountId, ready);
  const saveDraft = async () => {
    if (!room || room.state !== 'READY') return;
    try {
      await save.mutateAsync({ room: { type: room.type, groupIds: room.groupIds }, text });
      setText('');
      if (navigator.onLine) await upload.mutateAsync();
    } catch {
      /* Queries and mutations expose errors below; queued drafts remain encrypted. */
    }
  };
  const failure = saved.error || pending.error || save.error || upload.error;
  if (!ready || !room || room.state !== 'READY')
    return (
      <>
        <p role="status" className="text-xs text-text-secondary">
          {localize(room ? 'com_ui_leaf_incomplete' : 'com_ui_leaf_choose_group')}
        </p>
        {!!failure && <p role="alert">{localize('com_ui_leaf_draft_failed')}</p>}
      </>
    );
  const editor = (
    <div className="flex max-h-72 flex-col gap-2 overflow-y-auto p-3">
      <Label htmlFor="leaf-draft-text">{localize('com_ui_leaf_draft_text')}</Label>
      <Textarea
        id="leaf-draft-text"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!room || room.state !== 'READY' || !text.trim() || save.isLoading}
          onClick={() => void saveDraft()}
        >
          {localize('com_ui_leaf_save_draft')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!navigator.onLine || upload.isLoading || !pending.data?.length}
          onClick={() =>
            void upload.mutateAsync().catch(() => {
              /* Upload failure remains visible. */
            })
          }
        >
          {localize('com_ui_leaf_sync_drafts')}
        </Button>
      </div>
      {pending.data
        ?.filter((entry) => entry.draft.room.groupIds.every((id) => room.groupIds.includes(id)))
        .map((entry) => (
          <p key={entry.requestId}>
            {entry.draft.text} · {localize('com_ui_leaf_not_uploaded')}
          </p>
        ))}
      {saved.data
        ?.filter((draft) => draft.room.groupIds.every((id) => room.groupIds.includes(id)))
        .map((draft) => (
          <p key={draft.id}>
            {draft.text} · {formatDisplayDateTime(new Date(draft.updatedAt))}
          </p>
        ))}
    </div>
  );
  return (
    <>
      {!!failure && <p role="alert">{localize('com_ui_leaf_draft_failed')}</p>}
      {open !== undefined ? (
        <>
          {!!pending.data?.length && (
            <p role="status" className="text-xs text-text-secondary">
              {localize('com_ui_leaf_pending', { count: pending.data.length })}
            </p>
          )}
          <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg" aria-describedby={undefined}>
              <DialogTitle className="px-6 pt-6">{localize('com_ui_leaf_drafts')}</DialogTitle>
              {editor}
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <details className="min-w-0">
          <Button asChild variant="ghost" size="sm">
            <summary className="cursor-pointer">
              {localize('com_ui_leaf_drafts')} ·{' '}
              {pending.data === undefined
                ? localize('com_ui_loading')
                : localize('com_ui_leaf_pending', { count: pending.data.length })}
            </summary>
          </Button>
          {editor}
        </details>
      )}
    </>
  );
}
