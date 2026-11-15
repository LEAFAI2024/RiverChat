import { whatsappChatSourcePath } from 'librechat-data-provider';
import type { WhatsAppCompanyLineReadPort } from './assistant-tools';
import { createAuthorizedWhatsAppConversationLinkResolver } from './conversationLink';

const context = {
  projectId: '764',
  accountId: '12345678-1234-4234-a234-123456789012',
  chatId: '123@s.whatsapp.net',
};

it('returns the existing local chat route only after the read port confirms the exact chat', async () => {
  const read: WhatsAppCompanyLineReadPort = jest.fn(async () => ({
    accountId: context.accountId,
    page: { items: [{ id: context.chatId, title: 'Authorized chat' }], nextCursor: null },
  }));
  const resolve = createAuthorizedWhatsAppConversationLinkResolver(read);

  await expect(resolve(context, 'draft', 'action-1')).resolves.toBe(
    whatsappChatSourcePath(context.accountId, context.chatId),
  );
  expect(read).toHaveBeenCalledWith('chats', {
    groupId: context.projectId,
    accountId: context.accountId,
    search: context.chatId,
  });
});

it.each([
  { accountId: 'another-account', page: { items: [{ id: context.chatId }] } },
  { accountId: context.accountId, page: { items: [{ id: 'another-chat' }] } },
  { accountId: context.accountId, page: { items: 'invalid' } },
])('does not return a link when the authorized read result does not match: %j', async (result) => {
  const read: WhatsAppCompanyLineReadPort = jest.fn(async () => result);
  const resolve = createAuthorizedWhatsAppConversationLinkResolver(read);

  await expect(resolve(context, 'sent', 'provider-message-1')).resolves.toBeNull();
});

it('does not query or build a link without a real approval or provider reference', async () => {
  const read: WhatsAppCompanyLineReadPort = jest.fn(async () => ({
    accountId: context.accountId,
    page: { items: [{ id: context.chatId }] },
  }));
  const resolve = createAuthorizedWhatsAppConversationLinkResolver(read);

  await expect(resolve(context, 'sent', '')).resolves.toBeNull();
  expect(read).not.toHaveBeenCalled();
});
