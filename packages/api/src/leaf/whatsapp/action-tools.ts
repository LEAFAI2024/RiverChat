import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { WhatsAppWorkSessionBinding } from './workSessionEvidence';
import {
  hasWhatsAppMessageScope,
  whatsappTimestampMicroseconds,
  whatsappCapturedChatsDescription,
  whatsappCapturedMessageFields,
  whatsappCapturedMessagesDescription,
} from './assistant-tools';
import { FoundationError } from '../foundation/types';
import { whatsappSendActionSchema } from './inputs';

const groupId = z.string().regex(/^[1-9][0-9]*$/);
const accountId = z.string().uuid();
const cursor = z.string().min(1).max(4096).optional();
const search = z.string().trim().min(1).max(256).optional();
const policyVersion = z.number().int().positive().safe().optional();
type AccountsInput = { groupId: string; policyVersion?: number };
type ChatsInput = AccountsInput & { accountId: string; cursor?: string; search?: string };
type MessagesInput = ChatsInput & { chatId?: string; after?: string; before?: string };

export const whatsappActionInputs: {
  accounts: z.ZodType<AccountsInput>;
  chats: z.ZodType<ChatsInput>;
  messages: z.ZodType<MessagesInput>;
  send: typeof whatsappSendActionSchema;
} = {
  accounts: z.object({ groupId, policyVersion }).strict(),
  chats: z.object({ groupId, accountId, policyVersion, cursor, search }).strict(),
  messages: z
    .object({
      groupId,
      accountId,
      policyVersion,
      cursor,
      ...whatsappCapturedMessageFields,
    })
    .strict()
    .refine(hasWhatsAppMessageScope)
    .refine(
      ({ after, before }) =>
        !after ||
        !before ||
        whatsappTimestampMicroseconds(after) < whatsappTimestampMicroseconds(before),
    ),
  send: whatsappSendActionSchema,
};
export type WhatsAppActionOperation = keyof typeof whatsappActionInputs;
export type WhatsAppActionInput = z.infer<(typeof whatsappActionInputs)[WhatsAppActionOperation]>;
export interface WhatsAppActionInvocation {
  toolName: string;
  toolCallId: string;
  agentId: string;
  assistantMessageId: string;
  runEpoch: number;
  /** Supplied only by the server-owned Hub adapter; never model-visible input. */
  beforeExternalDispatch?: () => Promise<void>;
  /** Server-only WorkSession cross-reference; never part of tool input or result. */
  workSession?: WhatsAppWorkSessionBinding;
}
export type WhatsAppActionPort = (
  operation: WhatsAppActionOperation,
  input: WhatsAppActionInput,
  invocation: WhatsAppActionInvocation,
  maxResultChars: number,
  signal?: AbortSignal,
) => Promise<object>;

const invocationSchema = z.object({
  toolCall: z.object({ id: z.string().min(1) }),
  configurable: z.object({ [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: z.string().min(1) }),
});
const executionScopeSchema = z.tuple([z.string().min(1), z.number().int().positive().safe()]);

/** These identifiers come from the SDK invocation config, never model-visible tool arguments. */
export function resolveWhatsAppActionInvocation(
  config: unknown,
  toolName: string,
  agentId: string,
): Omit<WhatsAppActionInvocation, 'beforeExternalDispatch' | 'workSession'> {
  const parsed = invocationSchema.safeParse(config);
  if (!parsed.success) throw new FoundationError('WHATSAPP_ACTION_INVOCATION_INVALID');
  let decoded: unknown;
  try {
    decoded = JSON.parse(parsed.data.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]);
  } catch {
    throw new FoundationError('WHATSAPP_ACTION_INVOCATION_INVALID');
  }
  const scope = executionScopeSchema.safeParse(decoded);
  if (!scope.success) throw new FoundationError('WHATSAPP_ACTION_INVOCATION_INVALID');
  return {
    toolName,
    agentId,
    toolCallId: parsed.data.toolCall.id,
    assistantMessageId: scope.data[0],
    runEpoch: scope.data[1],
  };
}

/** Every operation uses the same request-owned policy, approval, outcome and reporting executor. */
export function createWhatsAppActionTools(
  invoke: WhatsAppActionPort,
  agentId: string,
  maxResultChars: number,
): StructuredToolInterface[] {
  const definitions = [
    {
      name: 'leaf_company_whatsapp_lines',
      operation: 'accounts' as const,
      description:
        'List private WhatsApp numbers assigned to the signed-in user and assigned company numbers in the exact conversation LEAF Group. Current permissions apply; queries require no CRS review.',
    },
    {
      name: 'leaf_company_whatsapp_chats',
      operation: 'chats' as const,
      description: `${whatsappCapturedChatsDescription} Current permissions apply; queries require no CRS review.`,
    },
    {
      name: 'leaf_company_whatsapp_messages',
      operation: 'messages' as const,
      description: `${whatsappCapturedMessagesDescription} Current permissions apply; queries require no CRS review.`,
    },
    {
      name: 'leaf_company_whatsapp_send',
      operation: 'send' as const,
      description:
        'Send one text WhatsApp message, or a photo from the current user message with an optional caption, to the exact phone number or WhatsApp chat ID provided by the user. A phone number may be new and need not exist in RiverChat contacts or chats. Convert the provided phone digits to a WhatsApp recipient ID without requiring recipient registration or classifying it as a company or personal number; WhatsApp determines whether the destination can receive the message. Text may use a private number assigned to the signed-in user or a company number assigned in the conversation LEAF Group. Photos require a company sender number. For photos, use only an image file ID listed in the current request context; the server verifies that it is an image owned by the current user and attached to this exact instruction. This is a real external send. System authorization, saved Project CRS and any required human approval are enforced. On confirmed send, respond briefly in one sentence, such as Message sent. Include the final text or approval details only if the user requests them; if quoting the sent text, use finalText and never the original draft after an edit. Do not infer whether a UI approval card appeared: approvalStatus is the authority. For failed or uncertain outcomes, report the actual status without claiming success. Omit provider message IDs, request IDs, technical footnotes and acceptance timestamps by default; retain those in the Action Log. If the user asks for a time, use their explicitly known local time zone from context, never assume the Project summary time zone is their location. If their local time zone is unknown, do not invent a conversion. Never invent a recipient or claim delivery/read without evidence. Do not mention an unconfirmed delivery status unless the user asks about delivery. A pending or uncertain result must not be retried as a new send.',
    },
  ];
  return definitions.map(({ name, operation, description }) =>
    tool(
      async (input, config) => {
        try {
          const parsed = whatsappActionInputs[operation].parse(input);
          const context: WhatsAppActionInvocation = resolveWhatsAppActionInvocation(
            config,
            name,
            agentId,
          );
          const result = config.signal
            ? await invoke(operation, parsed, context, maxResultChars, config.signal)
            : await invoke(operation, parsed, context, maxResultChars);
          return JSON.stringify(result);
        } catch (error) {
          let code = 'WHATSAPP_ACTION_UNAVAILABLE';
          if (error instanceof FoundationError) code = error.code;
          else if (error instanceof z.ZodError) code = 'WHATSAPP_ACTION_INPUT_INVALID';
          return JSON.stringify({
            success: false,
            code,
          });
        }
      },
      { name, description, schema: whatsappActionInputs[operation] },
    ),
  );
}
