import { createAuthorizedWhatsAppConversationLinkResolver } from './conversationLink';

describe('authorized WhatsApp conversation link', () => {
  const context = { projectId: 'p1', accountId: 'a1', chatId: 'c1' };
  it.each(['draft', 'sent', 'uncertain'] as const)(
    'resolves %s only for an authorized matching chat',
    async (kind) => {
      const read = jest
        .fn()
        .mockResolvedValue({ accountId: 'a1', page: { items: [{ id: 'c1' }] } });
      const link = await createAuthorizedWhatsAppConversationLinkResolver(read)(
        context,
        kind,
        'reference',
      );
      expect(link).toBeTruthy();
      expect(read).toHaveBeenCalledWith('chats', { groupId: 'p1', accountId: 'a1', search: 'c1' });
    },
  );
  it('does not return a link for a different chat or account', async () => {
    const read = jest
      .fn()
      .mockResolvedValue({ accountId: 'a1', page: { items: [{ id: 'other' }] } });
    expect(
      await createAuthorizedWhatsAppConversationLinkResolver(read)(context, 'sent', 'reference'),
    ).toBeNull();
    read.mockResolvedValue({ accountId: 'other', page: { items: [{ id: 'c1' }] } });
    expect(
      await createAuthorizedWhatsAppConversationLinkResolver(read)(context, 'sent', 'reference'),
    ).toBeNull();
  });
  it('propagates authorization or read failures', async () => {
    const read = jest.fn().mockRejectedValue(new Error('denied'));
    await expect(
      createAuthorizedWhatsAppConversationLinkResolver(read)(context, 'draft', 'reference'),
    ).rejects.toThrow('denied');
  });
});
