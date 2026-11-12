import { z } from 'zod';
import { whatsappChatSourcePath } from 'librechat-data-provider';
import type { WhatsAppCompanyLineReadPort } from './assistant-tools';

const authorizedChatPageSchema = z.object({
  accountId: z.string(),
  page: z.object({ items: z.array(z.object({ id: z.string() })) }),
});

/** Creates a local conversation link only after the current read port confirms the exact chat. */
export function createAuthorizedWhatsAppConversationLinkResolver(
  read: WhatsAppCompanyLineReadPort,
) {
  return async (
    context: { projectId: string; accountId: string; chatId: string },
    _kind: 'draft' | 'sent' | 'uncertain',
    reference: string,
  ): Promise<string | null> => {
    if (!reference.trim()) return null;
    const result = await read('chats', {
      groupId: context.projectId,
      accountId: context.accountId,
      search: context.chatId,
    });
    const page = authorizedChatPageSchema.safeParse(result);
    if (
      !page.success ||
      page.data.accountId !== context.accountId ||
      !page.data.page.items.some((chat) => chat.id === context.chatId)
    )
      return null;
    return whatsappChatSourcePath(context.accountId, context.chatId);
  };
}
