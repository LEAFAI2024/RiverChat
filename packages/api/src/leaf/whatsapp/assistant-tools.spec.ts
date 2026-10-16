import { FoundationError } from '../foundation/types';
import {
  createWhatsAppAssistantReadTools,
  createWhatsAppCompanyLineAssistantReadTools,
} from './assistant-tools';
import type {
  WhatsAppCompanyLineReadInput,
  WhatsAppCompanyLineReadOperation,
  WhatsAppReadInput,
  WhatsAppReadOperation,
  WhatsAppReadPort,
} from './assistant-tools';

const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';

type StructuredToolCallInput = {
  type: 'tool_call';
  id: string;
  name: string;
  args: Record<string, unknown>;
};

type ToolCallInvoker = {
  name: string;
  invoke(input: StructuredToolCallInput): Promise<{ content: unknown }>;
};

async function invokeTool(tool: ToolCallInvoker, args: Record<string, unknown>): Promise<string> {
  const result = await tool.invoke({
    type: 'tool_call',
    id: 'assistant-tools-spec',
    name: tool.name,
    args,
  });
  if (typeof result.content !== 'string') throw new Error('EXPECTED_TEXT_TOOL_OUTPUT');
  return result.content;
}

describe('owner-scoped WhatsApp assistant read tools', () => {
  test('registers read-only account, chat and message tools', () => {
    const tools = createWhatsAppAssistantReadTools(jest.fn());
    expect(tools.map((item) => item.name)).toEqual([
      'leaf_personal_whatsapp_accounts',
      'leaf_personal_whatsapp_chats',
      'leaf_personal_whatsapp_messages',
      'leaf_personal_whatsapp_all_chat_window',
    ]);
  });

  test('keeps assigned company-line tools separate from personal WhatsApp tools', async () => {
    const invoke = jest.fn(
      async (operation: WhatsAppCompanyLineReadOperation, input: WhatsAppCompanyLineReadInput) => ({
        operation,
        input,
      }),
    );
    const personal: WhatsAppReadPort = Object.assign(async () => null, { companyLine: invoke });
    const tools = createWhatsAppAssistantReadTools(personal);
    expect(tools.map((item) => item.name)).toEqual([
      'leaf_personal_whatsapp_accounts',
      'leaf_personal_whatsapp_chats',
      'leaf_personal_whatsapp_messages',
      'leaf_personal_whatsapp_all_chat_window',
      'leaf_company_whatsapp_lines',
      'leaf_company_whatsapp_chats',
      'leaf_company_whatsapp_messages',
    ]);
    const output = JSON.parse(
      await invokeTool(tools[5], {
        groupId: '901',
        accountId,
        search: 'Facilities',
        cursor: 'next-page',
      }),
    );
    expect(output).toEqual({
      success: true,
      scope: 'assigned_company_whatsapp_line',
      operation: 'chats',
      data: {
        operation: 'chats',
        input: { groupId: '901', accountId, search: 'Facilities', cursor: 'next-page' },
      },
    });
    expect(invoke).toHaveBeenCalledWith('chats', {
      groupId: '901',
      accountId,
      search: 'Facilities',
      cursor: 'next-page',
    });
  });

  test('company-line tools return safe failures for denied reads', async () => {
    const tool = createWhatsAppCompanyLineAssistantReadTools(async () => {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    })[1];
    const output = JSON.parse(await invokeTool(tool, { groupId: '901', accountId }));
    expect(output).toEqual({ success: false, code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
  });

  test('reads an exact account and ISO interval across every chat on the page', async () => {
    const after = '2026-10-11T00:00:00+08:00';
    const before = '2026-10-12T00:00:00+08:00';
    const invoke = jest.fn(async (operation: WhatsAppReadOperation, input: WhatsAppReadInput) => {
      if (!input.accountId) throw new Error('EXPECTED_ACCOUNT_ID');
      if (operation === 'chats')
        return {
          accountId: input.accountId,
          page: { items: [{ id: 'chat-a' }, { id: 'chat-b' }], nextCursor: null },
        };
      return {
        accountId: input.accountId,
        chatId: input.chatId,
        page: {
          items: [{ id: `${input.chatId}-message`, chatId: input.chatId }],
          nextCursor: null,
        },
      };
    });
    const tools = createWhatsAppAssistantReadTools(invoke);
    const output = JSON.parse(await invokeTool(tools[3], { accountId, after, before }));
    expect(output.success).toBe(true);
    expect(output.data.coverage).toEqual({
      complete: true,
      chatPagesRead: 1,
      startedAtBeginning: true,
      messagePagesRead: 2,
      nextChatCursor: null,
      pendingChatIds: [],
      oversizedPage: null,
    });
    expect(output.data.chats.map((item: { chat: { id: string } }) => item.chat.id)).toEqual([
      'chat-a',
      'chat-b',
    ]);
    expect(invoke).toHaveBeenCalledWith('chats', { accountId });
    expect(invoke).toHaveBeenCalledWith('messages', { accountId, chatId: 'chat-a', after, before });
    expect(invoke).toHaveBeenCalledWith('messages', { accountId, chatId: 'chat-b', after, before });
  });

  test('uses exact calendar boundaries for day and Monday-start week', async () => {
    const invoke = jest
      .fn()
      .mockImplementation(async (operation: string) =>
        operation === 'chats'
          ? { accountId, page: { items: [{ id: 'chat-a' }], nextCursor: null } }
          : { accountId, chatId: 'chat-a', page: { items: [], nextCursor: null } },
      );
    const tools = createWhatsAppAssistantReadTools(invoke);
    await invokeTool(tools[3], { accountId, day: '2026-10-11', utcOffset: '+08:00' });
    expect(invoke).toHaveBeenLastCalledWith('messages', {
      accountId,
      chatId: 'chat-a',
      after: '2026-10-10T15:59:59.999999Z',
      before: '2026-10-11T16:00:00.000Z',
    });
    await invokeTool(tools[3], { accountId, weekStart: '2026-10-12', utcOffset: '+08:00' });
    expect(invoke).toHaveBeenLastCalledWith('messages', {
      accountId,
      chatId: 'chat-a',
      after: '2026-10-11T15:59:59.999999Z',
      before: '2026-10-18T16:00:00.000Z',
    });
  });

  test('bounds reads and reports unfinished chats and message cursors', async () => {
    const invoke = jest.fn(async (operation: WhatsAppReadOperation, input: WhatsAppReadInput) => {
      if (operation === 'chats')
        return {
          accountId,
          page: {
            items: Array.from({ length: 10 }, (_, index) => ({ id: `chat-${index}` })),
            nextCursor: 'more-chats',
          },
        };
      return {
        accountId,
        chatId: input.chatId,
        page: {
          items: [{ id: `message-${input.cursor ?? 'first'}`, chatId: input.chatId }],
          nextCursor: input.cursor ? null : 'more-messages',
        },
      };
    });
    const output = JSON.parse(
      await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], {
        accountId,
        after: '2026-10-11T00:00:00Z',
        before: '2026-10-12T00:00:00Z',
      }),
    );
    expect(output.data.coverage).toEqual({
      complete: false,
      chatPagesRead: 1,
      startedAtBeginning: true,
      messagePagesRead: 8,
      nextChatCursor: 'more-chats',
      pendingChatIds: ['chat-4', 'chat-5', 'chat-6', 'chat-7', 'chat-8', 'chat-9'],
      oversizedPage: null,
    });
    expect(invoke).toHaveBeenCalledTimes(9);
    expect(invoke).toHaveBeenCalledWith(
      'messages',
      expect.objectContaining({
        chatId: 'chat-0',
        cursor: 'more-messages',
      }),
    );
  });

  test('reports incomplete coverage when one chat exhausts the message budget', async () => {
    const invoke = jest.fn(async (operation: string, input: { cursor?: string }) =>
      operation === 'chats'
        ? { accountId, page: { items: [{ id: 'chat-a' }], nextCursor: null } }
        : {
            accountId,
            chatId: 'chat-a',
            page: { items: [], nextCursor: input.cursor ? `next-${input.cursor}` : 'next-1' },
          },
    );
    const output = JSON.parse(
      await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], {
        accountId,
        after: '2026-10-11T00:00:00Z',
        before: '2026-10-12T00:00:00Z',
      }),
    );
    expect(output.data.coverage.complete).toBe(false);
    expect(output.data.coverage.messagePagesRead).toBe(8);
    expect(output.data.chats[0].nextMessageCursor).toEqual(expect.any(String));
    expect(invoke).toHaveBeenCalledTimes(9);
  });

  test('retains prior messages and cursor context when a later page exceeds the output budget', async () => {
    const invoke = jest.fn(async (operation: WhatsAppReadOperation, input: WhatsAppReadInput) => {
      if (operation === 'chats')
        return {
          accountId,
          page: { items: [{ id: 'chat-a' }, { id: 'chat-b' }], nextCursor: null },
        };
      return {
        accountId,
        chatId: input.chatId,
        page: {
          items: [
            {
              id: `message-${input.chatId}`,
              chatId: input.chatId,
              text: input.chatId === 'chat-a' ? 'safe' : 'x'.repeat(450 * 1024),
            },
          ],
          nextCursor: null,
        },
      };
    });
    const output = JSON.parse(
      await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], {
        accountId,
        day: '2026-10-11',
        utcOffset: 'Z',
      }),
    );
    expect(output.success).toBe(true);
    expect(output.data.chats[0].messages[0].text).toBe('safe');
    expect(output.data.chats[1].messages).toEqual([]);
    expect(output.data.coverage).toMatchObject({
      complete: false,
      oversizedPage: { chatId: 'chat-b', cursor: null },
    });
    expect(JSON.stringify(output)).not.toContain('x'.repeat(100));
  });

  test('does not claim completion when later chat pages remain', async () => {
    const invoke = jest.fn(async (operation: string) =>
      operation === 'chats'
        ? { accountId, page: { items: [], nextCursor: 'later-chats' } }
        : { accountId, chatId: 'unused', page: { items: [], nextCursor: null } },
    );
    const output = JSON.parse(
      await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], {
        accountId,
        day: '2026-10-11',
        utcOffset: 'Z',
      }),
    );
    expect(output.data.coverage.complete).toBe(false);
    expect(output.data.coverage.nextChatCursor).toBe('later-chats');
    expect(output.data.coverage.messagePagesRead).toBe(0);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('forwards a chat cursor without claiming full-account coverage', async () => {
    const invoke = jest.fn(async () => ({
      accountId,
      page: { items: [], nextCursor: null },
    }));
    const output = JSON.parse(
      await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], {
        accountId,
        day: '2026-10-11',
        utcOffset: 'Z',
        chatCursor: 'later-chats',
      }),
    );
    expect(invoke).toHaveBeenCalledWith('chats', { accountId, cursor: 'later-chats' });
    expect(output.data.coverage).toMatchObject({
      complete: false,
      startedAtBeginning: false,
      nextChatCursor: null,
    });
  });

  test('rejects missing scope, invalid windows, and injected ownership before reading', async () => {
    const invoke = jest.fn();
    const tool = createWhatsAppAssistantReadTools(invoke)[3];
    for (const input of [
      { day: '2026-10-11', utcOffset: '+08:00' },
      { accountId, day: '2026-02-30', utcOffset: '+08:00' },
      { accountId, weekStart: '2026-10-11', utcOffset: '+08:00' },
      { accountId, day: '2026-10-11' },
      { accountId, day: '2026-10-11', utcOffset: '+08:00', userId: 'other' },
      { accountId, after: '2026-10-12T00:00:00Z', before: '2026-10-11T00:00:00Z' },
      {
        accountId,
        after: '2026-10-11T00:00:00.1234567Z',
        before: '2026-10-12T00:00:00Z',
      },
    ])
      await expect(invokeTool(tool, input)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('fails closed on a port scope mismatch or failed owner authorization', async () => {
    const input = { accountId, day: '2026-10-11', utcOffset: 'Z' };
    const mismatched = createWhatsAppAssistantReadTools(async () => ({
      accountId: '4bf4087d-5aae-44b2-971e-7d4e3169b690',
      page: { items: [], nextCursor: null },
    }))[3];
    expect(JSON.parse(await invokeTool(mismatched, input))).toEqual({
      success: false,
      code: 'WHATSAPP_READ_UNAVAILABLE',
    });
    const denied = createWhatsAppAssistantReadTools(async () => {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    })[3];
    expect(JSON.parse(await invokeTool(denied, input))).toEqual({
      success: false,
      code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
    });
  });

  test('passes exact account and chat scope with time window to the server-owned port', async () => {
    const invoke = jest.fn().mockResolvedValue({ items: [], nextCursor: null });
    const tools = createWhatsAppAssistantReadTools(invoke);
    const input = {
      accountId,
      chatId: '60123456789@s.whatsapp.net',
      after: '2026-10-11T00:00:00+08:00',
      before: '2026-10-12T00:00:00+08:00',
    };
    const output = JSON.parse(await invokeTool(tools[2], input));
    expect(invoke).toHaveBeenCalledWith('messages', input);
    expect(output).toEqual({
      success: true,
      operation: 'messages',
      data: { items: [], nextCursor: null },
    });
  });

  test('compares message windows by instant across offsets and preserves microseconds', async () => {
    const invoke = jest.fn(async () => ({ items: [], nextCursor: null }));
    const tool = createWhatsAppAssistantReadTools(invoke)[2];
    const input = {
      accountId,
      chatId: '60123456789@s.whatsapp.net',
      after: '2026-10-12T00:00:00.123456+08:00',
      before: '2026-10-11T16:00:00.123457Z',
    };

    const output = JSON.parse(await invokeTool(tool, input));

    expect(output.success).toBe(true);
    expect(invoke).toHaveBeenCalledWith('messages', input);
  });

  test('all-chat windows compare offset timestamps at microsecond precision', async () => {
    const invoke = jest.fn(async (operation: WhatsAppReadOperation) =>
      operation === 'chats'
        ? { accountId, page: { items: [], nextCursor: null } }
        : { accountId, chatId: 'unused', page: { items: [], nextCursor: null } },
    );
    const input = {
      accountId,
      after: '2026-10-12T00:00:00.123456+08:00',
      before: '2026-10-11T16:00:00.123457Z',
    };

    const output = JSON.parse(await invokeTool(createWhatsAppAssistantReadTools(invoke)[3], input));

    expect(output.success).toBe(true);
    expect(invoke).toHaveBeenCalledWith('chats', { accountId });
  });

  test('rejects microsecond-inverted windows before reading', async () => {
    const invoke = jest.fn();
    const tools = createWhatsAppAssistantReadTools(invoke);
    const inverted = {
      accountId,
      chatId: '60123456789@s.whatsapp.net',
      after: '2026-10-12T00:00:00.123457+08:00',
      before: '2026-10-11T16:00:00.123456Z',
    };

    await expect(invokeTool(tools[2], inverted)).rejects.toThrow();
    await expect(
      invokeTool(tools[3], {
        accountId,
        after: inverted.after,
        before: inverted.before,
      }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('does not invoke for missing IDs, inverted dates or injected ownership', async () => {
    const invoke = jest.fn();
    const tools = createWhatsAppAssistantReadTools(invoke);
    await expect(invokeTool(tools[2], { accountId, chatId: '' })).rejects.toThrow();
    await expect(
      invokeTool(tools[2], {
        accountId,
        chatId: 'chat',
        after: '2026-10-12T00:00:00+08:00',
        before: '2026-10-11T00:00:00+08:00',
      }),
    ).rejects.toThrow();
    await expect(invokeTool(tools[1], { accountId, userId: 'someone-else' })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('failed owner authorization remains a failure and reveals no private text', async () => {
    const tools = createWhatsAppAssistantReadTools(async () => {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    });
    const output = JSON.parse(await invokeTool(tools[1], { accountId }));
    expect(output).toEqual({ success: false, code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
  });
});
