import { z } from 'zod';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { QueryKeys, MutationKeys, dataService } from 'librechat-data-provider';
import type { WhatsAppFailedSendPage } from 'librechat-data-provider';
import type { InfiniteData } from '@tanstack/react-query';
import { useWhatsAppOwnerScope } from './whatsappConnection';
import { isLeafSessionCurrent } from './session';

const itemSchema = z
  .object({
    clientRequestId: z.string().uuid(),
    chatId: z.string().min(1),
    text: z.string().max(65536),
    hasAttachment: z.boolean(),
    retryPending: z.boolean(),
    voice: z.literal(true).optional(),
    attachmentFilename: z.string().min(1).max(255).optional(),
    attachmentRetryUnavailable: z.literal(true).optional(),
    forward: z
      .object({
        chatId: z.string().min(1),
        messageId: z.string().min(1),
        confirmed: z.literal(true),
        previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    rejectedAt: z.string().datetime({ offset: true }),
    replyTo: z
      .object({ messageId: z.string().min(1), senderId: z.string().min(1).optional() })
      .strict()
      .optional(),
    mentions: z.array(z.string().min(1)).max(256).optional(),
  })
  .strict();
const pageSchema: z.ZodType<WhatsAppFailedSendPage> = z
  .object({ items: z.array(itemSchema).max(100), nextCursor: z.string().uuid().nullable() })
  .strict();

export function useWhatsAppFailedSends(userId: string, accountId: string, chatId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const key = [...scope.key, chatId, QueryKeys.whatsappFailedSends];
  const pages = useInfiniteQuery<WhatsAppFailedSendPage, Error>(
    key,
    async ({ pageParam, signal }) => {
      scope.check();
      const result = pageSchema.parse(
        await dataService.getWhatsAppFailedSends(accountId, chatId, pageParam, signal),
      );
      scope.check();
      if (signal?.aborted || result.items.some((item) => item.chatId !== chatId))
        throw new Error('WHATSAPP_FAILED_HISTORY_INVALID');
      if (
        new Set(result.items.map((item) => item.clientRequestId)).size !== result.items.length ||
        result.nextCursor === pageParam
      )
        throw new Error('WHATSAPP_FAILED_HISTORY_INVALID');
      return result;
    },
    {
      enabled: scope.active && !!accountId && !!chatId,
      retry: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      refetchInterval: (data) =>
        data?.pages.some((page) => page.items.some((item) => item.retryPending)) ? 5000 : false,
      refetchIntervalInBackground: false,
    },
  );
  const dismiss = useMutation<{ success: true }, Error, string>(
    async (requestId) => {
      scope.check();
      const result = z
        .object({ success: z.literal(true) })
        .strict()
        .parse(await dataService.dismissWhatsAppFailedSend(accountId, chatId, requestId));
      scope.check();
      return result;
    },
    {
      mutationKey: [MutationKeys.whatsappDismissFailedSend, userId, accountId, chatId],
      retry: false,
      onSuccess: (_result, requestId) => {
        if (!isLeafSessionCurrent(scope.session)) return;
        scope.queryClient.setQueryData<InfiniteData<WhatsAppFailedSendPage>>(key, (current) =>
          current
            ? {
                ...current,
                pages: current.pages.map((page) => ({
                  ...page,
                  items: page.items.filter((item) => item.clientRequestId !== requestId),
                })),
              }
            : current,
        );
        void scope.queryClient.invalidateQueries(key);
      },
    },
  );
  return { pages, dismiss, active: scope.active };
}
