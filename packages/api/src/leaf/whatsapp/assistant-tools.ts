import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { FoundationError } from '../foundation/types';

const accountId = z.string().uuid();
const chatId = z.string().min(1).max(512);
const cursor = z.string().min(1).max(4096);
const timestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/)
  .datetime({ offset: true });
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
const utcOffset = z.string().regex(/^(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/);

function timestampMicroseconds(value: string): bigint {
  const milliseconds = Date.parse(value);
  const fraction = value.match(/\.(\d{1,6})(?=Z|[+-])/u)?.[1] ?? '';
  const subMillisecondMicroseconds = fraction.padEnd(6, '0').slice(3) || '0';
  return BigInt(milliseconds) * 1000n + BigInt(subMillisecondMicroseconds);
}

const allChatWindow = z.union([
  z
    .object({ accountId, after: timestamp, before: timestamp, chatCursor: cursor.optional() })
    .strict()
    .refine(({ after, before }) => timestampMicroseconds(after) < timestampMicroseconds(before)),
  z.object({ accountId, day: date, utcOffset, chatCursor: cursor.optional() }).strict(),
  z
    .object({ accountId, weekStart: date, utcOffset, chatCursor: cursor.optional() })
    .strict()
    .refine(({ weekStart }) => new Date(`${weekStart}T00:00:00Z`).getUTCDay() === 1),
]);
const chatPage = z.object({
  accountId,
  page: z.object({
    items: z.array(z.object({ id: chatId }).passthrough()),
    nextCursor: cursor.nullable(),
  }),
});
const messagePage = z.object({
  accountId,
  chatId,
  page: z.object({
    items: z.array(z.object({ id: chatId, chatId }).passthrough()),
    nextCursor: cursor.nullable(),
  }),
});
const maxMessagePages = 8;
const maxWindowMessageBytes = 400 * 1024;

function allChatInterval(input: z.infer<typeof allChatWindow>) {
  if ('after' in input) return { after: input.after, before: input.before };
  const start = Date.parse(
    `${'day' in input ? input.day : input.weekStart}T00:00:00${input.utcOffset}`,
  );
  const end = start + ('day' in input ? 1 : 7) * 24 * 60 * 60 * 1000;
  const after = new Date(start - 1000).toISOString().replace(/\.000Z$/, '.999999Z');
  return { after, before: new Date(end).toISOString() };
}

async function readAllChatWindow(invoke: WhatsAppReadPort, input: z.infer<typeof allChatWindow>) {
  const interval = allChatInterval(input);
  const response = chatPage.parse(
    await invoke('chats', {
      accountId: input.accountId,
      ...(input.chatCursor === undefined ? {} : { cursor: input.chatCursor }),
    }),
  );
  if (response.accountId !== input.accountId) throw new Error('WHATSAPP_READ_SCOPE_MISMATCH');
  const chats = [];
  let pagesRead = 0;
  let messageBytes = 0;
  let pendingChatIds: string[] = [];
  let oversizedPage: { chatId: string; cursor: string | null } | null = null;
  for (const [index, chat] of response.page.items.entries()) {
    if (pagesRead === maxMessagePages) {
      pendingChatIds = response.page.items.slice(index).map((item) => item.id);
      break;
    }
    const messages = [];
    let nextMessageCursor: string | null = null;
    do {
      const pageInput = {
        accountId: input.accountId,
        chatId: chat.id,
        ...interval,
        ...(nextMessageCursor === null ? {} : { cursor: nextMessageCursor }),
      };
      const page = messagePage.parse(await invoke('messages', pageInput));
      if (
        page.accountId !== input.accountId ||
        page.chatId !== chat.id ||
        page.page.items.some((message) => message.chatId !== chat.id)
      )
        throw new Error('WHATSAPP_READ_SCOPE_MISMATCH');
      if (page.page.nextCursor !== null && page.page.nextCursor === nextMessageCursor)
        throw new Error('WHATSAPP_READ_CURSOR_STALLED');
      const pageBytes = Buffer.byteLength(JSON.stringify(page.page.items), 'utf8');
      if (messageBytes + pageBytes > maxWindowMessageBytes) {
        oversizedPage = { chatId: chat.id, cursor: nextMessageCursor };
        pendingChatIds = response.page.items.slice(index + 1).map((item) => item.id);
        break;
      }
      messageBytes += pageBytes;
      messages.push(...page.page.items);
      pagesRead += 1;
      nextMessageCursor = page.page.nextCursor;
    } while (nextMessageCursor !== null && pagesRead < maxMessagePages);
    chats.push({ chat, messages, nextMessageCursor });
    if (oversizedPage) break;
  }
  return {
    accountId: input.accountId,
    interval,
    intervalSemantics: 'after_exclusive_before_exclusive' as const,
    chats,
    coverage: {
      complete:
        input.chatCursor === undefined &&
        response.page.nextCursor === null &&
        pendingChatIds.length === 0 &&
        oversizedPage === null &&
        chats.every((chat) => chat.nextMessageCursor === null),
      chatPagesRead: 1,
      startedAtBeginning: input.chatCursor === undefined,
      messagePagesRead: pagesRead,
      nextChatCursor: response.page.nextCursor,
      pendingChatIds,
      oversizedPage,
    },
  };
}
const inputs = {
  accounts: z.object({}).strict(),
  chats: z
    .object({
      accountId,
      search: z.string().trim().min(1).max(256).optional(),
      cursor: cursor.optional(),
    })
    .strict(),
  messages: z
    .object({
      accountId,
      chatId,
      search: z.string().trim().min(1).max(256).optional(),
      after: timestamp.optional(),
      before: timestamp.optional(),
      cursor: cursor.optional(),
    })
    .strict()
    .refine(
      (value) =>
        !value.after ||
        !value.before ||
        timestampMicroseconds(value.after) < timestampMicroseconds(value.before),
    ),
  allChatWindow,
};

const companyLineInputs = {
  accounts: z.object({ groupId: z.string().regex(/^[1-9][0-9]*$/) }).strict(),
  chats: z
    .object({
      groupId: z.string().regex(/^[1-9][0-9]*$/),
      accountId,
      search: z.string().trim().min(1).max(256).optional(),
      cursor: cursor.optional(),
    })
    .strict(),
  messages: z
    .object({
      groupId: z.string().regex(/^[1-9][0-9]*$/),
      accountId,
      chatId,
      search: z.string().trim().min(1).max(256).optional(),
      after: timestamp.optional(),
      before: timestamp.optional(),
      cursor: cursor.optional(),
    })
    .strict()
    .refine(
      (value) =>
        !value.after ||
        !value.before ||
        timestampMicroseconds(value.after) < timestampMicroseconds(value.before),
    ),
};

export type WhatsAppReadInput =
  | {
      accountId?: never;
      chatId?: never;
      search?: never;
      after?: never;
      before?: never;
      cursor?: never;
    }
  | {
      accountId: string;
      chatId?: never;
      search?: string;
      cursor?: string;
      after?: never;
      before?: never;
    }
  | {
      accountId: string;
      chatId: string;
      search?: string;
      after?: string;
      before?: string;
      cursor?: string;
    };
export type WhatsAppReadOperation = 'accounts' | 'chats' | 'messages';
export type WhatsAppReadPort = ((
  operation: WhatsAppReadOperation,
  input: WhatsAppReadInput,
) => Promise<unknown>) & {
  /** Optional, independently scoped company-line reads; personal tools never call this port. */
  companyLine?: WhatsAppCompanyLineReadPort;
};

export type WhatsAppCompanyLineReadOperation = 'accounts' | 'chats' | 'messages';
export type WhatsAppCompanyLineReadInput =
  | {
      groupId: string;
      accountId?: never;
      chatId?: never;
      search?: never;
      after?: never;
      before?: never;
      cursor?: never;
    }
  | {
      groupId: string;
      accountId: string;
      chatId?: never;
      search?: string;
      after?: never;
      before?: never;
      cursor?: string;
    }
  | {
      groupId: string;
      accountId: string;
      chatId: string;
      search?: string;
      after?: string;
      before?: string;
      cursor?: string;
    };
export type WhatsAppCompanyLineReadPort = (
  operation: WhatsAppCompanyLineReadOperation,
  input: WhatsAppCompanyLineReadInput,
) => Promise<unknown>;

export function createWhatsAppCompanyLineAssistantReadTools(invoke: WhatsAppCompanyLineReadPort) {
  const definitions = [
    {
      name: 'leaf_company_whatsapp_lines',
      operation: 'accounts' as const,
      description:
        'List only company WhatsApp lines currently assigned to the authenticated user. Supply a LEAF Group from this conversation. A line assignment is checked independently of the Group context. Read-only.',
      schema: companyLineInputs.accounts,
    },
    {
      name: 'leaf_company_whatsapp_chats',
      operation: 'chats' as const,
      description:
        'Page captured chats from one exact company WhatsApp line currently assigned to the authenticated user. Supply a LEAF Group from this conversation. Search matches chat identity, not message bodies. Follow nextCursor for more. Read-only.',
      schema: companyLineInputs.chats,
    },
    {
      name: 'leaf_company_whatsapp_messages',
      operation: 'messages' as const,
      description:
        'Read one exact chat from a company WhatsApp line currently assigned to the authenticated user. Supply a LEAF Group from this conversation. Supports optional message-text search and ISO time boundaries. Follow nextCursor until null before claiming the requested page is complete. A failed or partial page is not an empty chat. Read-only; never sends.',
      schema: companyLineInputs.messages,
    },
  ];
  return definitions.map(({ name, operation, description, schema }) =>
    tool(
      async (unparsed) => {
        try {
          const input = schema.parse(unparsed);
          const data = await invoke(operation, input as WhatsAppCompanyLineReadInput);
          const output = JSON.stringify({
            success: true,
            scope: 'assigned_company_whatsapp_line',
            operation,
            data,
          });
          if (Buffer.byteLength(output, 'utf8') > 512 * 1024)
            return JSON.stringify({ success: false, code: 'WHATSAPP_READ_RESULT_TOO_LARGE' });
          return output;
        } catch (error) {
          return JSON.stringify({
            success: false,
            code: error instanceof FoundationError ? error.code : 'WHATSAPP_READ_UNAVAILABLE',
          });
        }
      },
      { name, description, schema },
    ),
  );
}

export function createWhatsAppAssistantReadTools(invoke: WhatsAppReadPort) {
  const definitions = [
    {
      name: 'leaf_personal_whatsapp_accounts',
      operation: 'accounts' as const,
      description:
        'List only this authenticated RiverChat user’s configured personal WhatsApp accounts. This does not give access to another user or a LEAF Group account.',
      schema: inputs.accounts,
    },
    {
      name: 'leaf_personal_whatsapp_chats',
      operation: 'chats' as const,
      description:
        'Page this owner’s captured WhatsApp chats in one exact account. Optional search matches chat identity, not message bodies. Follow nextCursor for more; one page is not the whole inbox. Read-only.',
      schema: inputs.chats,
    },
    {
      name: 'leaf_personal_whatsapp_messages',
      operation: 'messages' as const,
      description:
        'Read one exact, owner-scoped WhatsApp chat with optional message-text search and ISO time boundaries. Follow nextCursor until null before claiming the requested period is complete. A failed or partial page is not an empty chat. Read-only; never sends.',
      schema: inputs.messages,
    },
    {
      name: 'leaf_personal_whatsapp_all_chat_window',
      operation: 'all_chat_window' as const,
      description:
        'Read captured-store messages across this owner’s chats in one exact account for an explicit ISO interval, calendar day, or Monday-start week with a fixed UTC offset. ISO after/before are exclusive. Uses at most one chat page and eight message pages. Coverage is complete only for the captured store, from the first chat page when every returned cursor is null, no chats remain pending, and oversizedPage is null; it does not prove provider capture completeness. Read pendingChatIds with the messages tool, follow nextMessageCursor for unfinished chats, and pass nextChatCursor as chatCursor for later chat pages. An oversizedPage identifies a page whose content was not returned; narrow the query rather than retrying that same window. Read-only; never sends.',
      schema: inputs.allChatWindow,
    },
  ];
  const personalTools = definitions.map(({ name, operation, description, schema }) =>
    tool(
      async (unparsed) => {
        try {
          const input = schema.parse(unparsed);
          const data =
            operation === 'all_chat_window'
              ? await readAllChatWindow(invoke, inputs.allChatWindow.parse(input))
              : await invoke(operation, input as WhatsAppReadInput);
          const output = JSON.stringify({ success: true, operation, data });
          if (Buffer.byteLength(output, 'utf8') > 512 * 1024)
            return JSON.stringify({ success: false, code: 'WHATSAPP_READ_RESULT_TOO_LARGE' });
          return output;
        } catch (error) {
          return JSON.stringify({
            success: false,
            code: error instanceof FoundationError ? error.code : 'WHATSAPP_READ_UNAVAILABLE',
          });
        }
      },
      { name, description, schema },
    ),
  );
  return invoke.companyLine
    ? [...personalTools, ...createWhatsAppCompanyLineAssistantReadTools(invoke.companyLine)]
    : personalTools;
}
