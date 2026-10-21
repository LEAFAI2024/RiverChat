import { useState } from 'react';
import { z } from 'zod';
import { useInfiniteQuery } from '@tanstack/react-query';
import { PermissionTypes, request } from 'librechat-data-provider';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@librechat/client';
import { whatsappBase } from '~/data-provider/Leaf/whatsappConnection';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import ReplySheet from './ReplySheet';

const historyItemSchema = z
  .object({
    accountId: z.string().uuid(),
    approvalId: z.string().uuid(),
    conversationId: z.string().min(1),
    assistantMessageId: z.string().min(1),
    recipients: z.array(z.string().min(1).max(512)).min(1).max(20),
    createdAt: z.string().datetime(),
  })
  .strict();
const historyPageSchema = z
  .object({
    items: z.array(historyItemSchema).max(25),
    nextCursor: z.string().min(1).max(256).nullable(),
  })
  .strict();
type HistoryItem = z.infer<typeof historyItemSchema>;
type HistoryPage = z.infer<typeof historyPageSchema>;

/** Opens a durable, owner-scoped approval without relying on the original tab's selection. */
export default function ApprovalHistory({
  userId,
  conversationId,
}: {
  userId: string;
  conversationId?: string;
}) {
  const localize = useLocalize();
  const access = useFeatureAccess(PermissionTypes.LEAF_WHATSAPP, true);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<HistoryItem | null>(null);
  const query = useInfiniteQuery<HistoryPage, Error>(
    ['leaf-whatsapp-approval-history', userId, conversationId],
    async ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (conversationId) params.set('conversationId', conversationId);
      if (pageParam) params.set('cursor', String(pageParam));
      const queryString = params.toString();
      const raw = await request.get(
        `${whatsappBase()}/approved-replies${queryString ? `?${queryString}` : ''}`,
        { signal },
      );
      const page = historyPageSchema.parse(raw);
      if (conversationId && page.items.some((item) => item.conversationId !== conversationId))
        throw new Error('WHATSAPP_APPROVAL_RESPONSE_INVALID');
      return page;
    },
    {
      enabled: open && !!userId && conversationId !== 'new' && access,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );
  if (!access || !userId || conversationId === 'new') return null;
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {localize('com_ui_leaf_approved_replies')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={false} className="max-h-[90dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between gap-2">
              <DialogTitle>{localize('com_ui_leaf_approved_replies')}</DialogTitle>
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                {localize('com_ui_close')}
              </Button>
            </div>
            <DialogDescription>
              {localize(
                conversationId
                  ? 'com_ui_leaf_approved_replies_description'
                  : 'com_ui_leaf_approved_replies_all_description',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-6 pb-4 text-sm">
            {query.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
            {query.isError && (
              <div className="space-y-2">
                <p role="alert">{localize('com_ui_leaf_approved_replies_error')}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void query.refetch()}
                >
                  {localize('com_ui_leaf_retry')}
                </Button>
              </div>
            )}
            {!query.isLoading && !query.isError && items.length === 0 && (
              <p>
                {localize(
                  conversationId
                    ? 'com_ui_leaf_approved_replies_empty'
                    : 'com_ui_leaf_approved_replies_all_empty',
                )}
              </p>
            )}
            {items.map((item) => (
              <div key={item.approvalId} className="border-border-light space-y-1 border-t pt-2">
                <p className="text-text-primary">
                  {formatDisplayDateTime(new Date(item.createdAt))}
                </p>
                <p className="text-text-secondary break-all text-xs">
                  {localize('com_ui_leaf_whatsapp_account', { id: item.accountId })}
                </p>
                <p className="text-text-secondary break-all text-xs">
                  {item.recipients.join(', ')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSelected(item);
                    setOpen(false);
                  }}
                >
                  {localize('com_ui_leaf_review_approved_reply')}
                </Button>
              </div>
            ))}
            {query.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {localize('com_ui_leaf_load_older_replies')}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {selected && (
        <ReplySheet
          key={selected.approvalId}
          userId={userId}
          conversationId={selected.conversationId}
          messageId={selected.assistantMessageId}
          draft=""
          recoveredFromStorage
          chats={selected.recipients.map((chatId) => ({
            kind: 'whatsapp_chat',
            accountId: selected.accountId,
            chatId,
            label: chatId,
          }))}
          references={[]}
          onDismiss={() => setSelected(null)}
        />
      )}
    </>
  );
}
