import { useState } from 'react';
import { UserRound, UsersRound } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@librechat/client';
import { useWhatsAppGroupInfo } from '~/data-provider/Leaf/whatsappGroup';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

export default function GroupInfo({
  userId,
  accountId,
  chatId,
  open,
  onOpenChange,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const group = useWhatsAppGroupInfo(userId, accountId, chatId, open);
  const [search, setSearch] = useState('');
  if (!open || !group.active) return null;
  const snapshot = group.data;
  const term = search.trim().toLocaleLowerCase('en');
  const owner = snapshot?.ownerId
    ? snapshot.participants.find((participant) => participant.id === snapshot.ownerId)
    : undefined;
  const members = snapshot?.participants.filter(
    (member) =>
      member.id.toLocaleLowerCase('en').includes(term) ||
      member.name?.toLocaleLowerCase('en').includes(term),
  );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="inset-y-4 left-auto right-4 flex max-h-full w-[calc(100%-2rem)] max-w-md translate-x-0 translate-y-0 flex-col overflow-hidden rounded-theme-surface p-0 sm:inset-y-4 sm:right-4 sm:m-0"
      >
        <DialogHeader className="shrink-0 pr-4">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{localize('com_ui_whatsapp_group_info')}</DialogTitle>
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {localize('com_ui_close')}
            </Button>
          </div>
          <DialogDescription>{localize('com_ui_whatsapp_group_snapshot')}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-6">
          <Status
            loading={group.isLoading && group.isFetching}
            error={group.error}
            retry={() => void group.refetch()}
          />
          {snapshot && (
            <>
              <div className="flex items-center gap-3">
                <UsersRound aria-hidden="true" className="size-8 shrink-0 text-text-secondary" />
                <h3 className="min-w-0 break-words font-semibold">
                  {snapshot.name ?? snapshot.id}
                </h3>
              </div>
              <p className="break-all text-xs text-text-secondary">{snapshot.id}</p>
              {snapshot.ownerId && (
                <div
                  aria-label={localize('com_ui_whatsapp_group_owner')}
                  className="flex items-start gap-3 rounded-theme-control bg-surface-secondary p-3"
                >
                  <UserRound
                    aria-hidden="true"
                    className="mt-0.5 size-5 shrink-0 text-text-secondary"
                  />
                  <div className="min-w-0">
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_whatsapp_group_owner')}
                    </p>
                    <p className="break-words text-sm font-medium">
                      {owner?.name ?? snapshot.ownerId}
                    </p>
                    {owner?.name && (
                      <p className="break-all text-xs text-text-secondary">{snapshot.ownerId}</p>
                    )}
                  </div>
                </div>
              )}
              <p className="text-sm">
                {localize('com_ui_whatsapp_snapshot_members', {
                  count: snapshot.participants.length,
                })}
              </p>
              <p className="text-xs text-text-secondary">
                {localize('com_ui_whatsapp_snapshot_updated')}{' '}
                <time dateTime={snapshot.updatedAt}>
                  {new Date(snapshot.updatedAt).toLocaleString('en')}
                </time>
              </p>
              {snapshot.participantsUpdatedAt && (
                <p className="text-xs text-text-secondary">
                  {localize('com_ui_whatsapp_members_updated')}{' '}
                  <time dateTime={snapshot.participantsUpdatedAt}>
                    {new Date(snapshot.participantsUpdatedAt).toLocaleString('en')}
                  </time>
                </p>
              )}
              <Input
                type="search"
                value={search}
                aria-label={localize('com_ui_whatsapp_search_members')}
                placeholder={localize('com_ui_whatsapp_search_members')}
                onChange={(event) => setSearch(event.target.value)}
              />
              {snapshot.participants.length === 0 && (
                <p role="status">{localize('com_ui_whatsapp_members_empty')}</p>
              )}
              {snapshot.participants.length > 0 && members?.length === 0 && (
                <p role="status">{localize('com_ui_whatsapp_members_no_results')}</p>
              )}
              <ul className="space-y-3" aria-label={localize('com_ui_whatsapp_members')}>
                {members?.map((member) => (
                  <li key={member.id} className="flex items-center gap-3">
                    <UserRound aria-hidden="true" className="size-5 shrink-0 text-text-secondary" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{member.name ?? member.id}</p>
                      {member.name && (
                        <p className="break-all text-xs text-text-secondary">{member.id}</p>
                      )}
                    </div>
                    {member.role !== 'member' && (
                      <span className="rounded-theme-control bg-surface-secondary px-2 py-1 text-xs text-text-secondary">
                        {localize(
                          member.role === 'superadmin'
                            ? 'com_ui_whatsapp_superadmin'
                            : 'com_ui_whatsapp_admin',
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
