import {
  createWhatsAppCompanyLineAssistantReadTools,
  type WhatsAppCompanyLineReadInput,
  type WhatsAppCompanyLineReadOperation,
} from './assistant-tools';
import { WhatsAppCompanyLineError } from '../whatsapp-company-lines/types';
import { FoundationError } from '../foundation/types';

const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';

type InvokableTool = {
  name: string;
  invoke(input: {
    type: 'tool_call';
    id: string;
    name: string;
    args: Record<string, unknown>;
  }): Promise<{ content: unknown }>;
};

async function invokeTool(tool: InvokableTool, args: Record<string, unknown>): Promise<string> {
  const result = await tool.invoke({
    type: 'tool_call',
    id: 'whatsapp-company-tools-spec',
    name: tool.name,
    args,
  });
  if (typeof result.content !== 'string') throw new Error('EXPECTED_TEXT_TOOL_OUTPUT');
  return result.content;
}

describe('company WhatsApp assistant read tools', () => {
  test('exposes only read-only company line, chat and message tools', () => {
    const tools = createWhatsAppCompanyLineAssistantReadTools(jest.fn(), 1000);
    expect(tools.map(({ name }) => name)).toEqual([
      'leaf_company_whatsapp_lines',
      'leaf_company_whatsapp_chats',
      'leaf_company_whatsapp_messages',
    ]);
  });

  test('passes the exact Group and account scope to the request-bound port', async () => {
    const invoke = jest.fn(
      async (operation: WhatsAppCompanyLineReadOperation, input: WhatsAppCompanyLineReadInput) => ({
        operation,
        input,
      }),
    );
    const tools = createWhatsAppCompanyLineAssistantReadTools(invoke, 1000);
    const args = { groupId: '901', accountId, chatId: 'chat-1', after: '2026-10-21T00:00:00Z' };
    const output = JSON.parse(await invokeTool(tools[2] as InvokableTool, args));

    expect(output).toEqual({
      success: true,
      scope: 'assigned_company_line',
      operation: 'messages',
      data: { operation: 'messages', input: args },
    });
    expect(invoke).toHaveBeenCalledWith('messages', args);
  });

  test('rejects non-LEAF Group input without invoking the port', async () => {
    const invoke = jest.fn();
    const tool = createWhatsAppCompanyLineAssistantReadTools(invoke, 1000)[0] as InvokableTool;

    await expect(
      invokeTool(tool, { groupId: 'external-project', userId: 'other' }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  test('passes cross-chat search without widening the account or Group', async () => {
    const invoke = jest.fn().mockResolvedValue({ coverage: 'captured_only', page: { items: [] } });
    const tool = createWhatsAppCompanyLineAssistantReadTools(invoke, 1000)[2] as InvokableTool;
    const scope = { groupId: '901', accountId };
    await expect(invokeTool(tool, scope)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
    const args = { ...scope, search: 'invoice' };
    expect(JSON.parse(await invokeTool(tool, args))).toMatchObject({
      success: true,
      data: { coverage: 'captured_only', page: { items: [] } },
    });
    expect(invoke).toHaveBeenCalledWith('messages', args);
  });

  test('returns a stable denial code without exposing exception details', async () => {
    const tool = createWhatsAppCompanyLineAssistantReadTools(async () => {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    }, 1000)[1] as InvokableTool;
    const output = JSON.parse(await invokeTool(tool, { groupId: '901', accountId }));

    expect(output).toEqual({ success: false, code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
  });

  test.each([
    new Error('private database detail'),
    new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED'),
  ])('does not expose internal provider or database errors: %s', async (error) => {
    const tool = createWhatsAppCompanyLineAssistantReadTools(async () => {
      throw error;
    }, 1000)[0] as InvokableTool;
    const output = await invokeTool(tool, { groupId: '901' });

    expect(output).toBe(JSON.stringify({ success: false, code: 'WHATSAPP_READ_UNAVAILABLE' }));
    expect(output).not.toContain('private database detail');
  });

  test.each([
    ['CHAT_NOT_FOUND', 'WHATSAPP_CHAT_NOT_FOUND'],
    ['CURSOR_INVALID', 'WHATSAPP_CURSOR_INVALID'],
    ['DATABASE_RECORD_INVALID', 'WHATSAPP_READ_UNAVAILABLE'],
  ] as const)('returns the allowed read code for %s', async (internal, code) => {
    const tool = createWhatsAppCompanyLineAssistantReadTools(async () => {
      throw new WhatsAppCompanyLineError(internal);
    }, 1000)[2] as InvokableTool;
    const output = await invokeTool(tool, { groupId: '901', accountId, chatId: 'chat-1' });
    expect(JSON.parse(output)).toEqual({ success: false, code });
  });

  test('blocks tool output above the configured result limit', async () => {
    const tool = createWhatsAppCompanyLineAssistantReadTools(
      async () => ({ content: 'x'.repeat(100) }),
      64,
    )[0] as InvokableTool;
    const output = await invokeTool(tool, { groupId: '901' });

    expect(output).toBe(JSON.stringify({ success: false, code: 'WHATSAPP_READ_RESULT_TOO_LARGE' }));
  });
});
