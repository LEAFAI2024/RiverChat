import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { ToolMessage } from '@librechat/agents/langchain/messages';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as Server } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { snapshotPrivateDraftInvocation } from './draftInvocation';

const address = z
  .string()
  .max(254)
  .email()
  .regex(/^[\x21-\x7e]+$/);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
export type PrivateEmailSendToolInput = {
  action: 'send' | 'reply' | 'forward';
  sourceMessage?: { folder: string; uid: number; uidValidity: number };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  attachments: { fileId: string; version: string }[];
};
const inputSchema: z.ZodType<PrivateEmailSendToolInput> = z
  .strictObject({
    action: z.enum(['send', 'reply', 'forward']),
    sourceMessage: z
      .strictObject({
        folder: id,
        uid: z.number().int().min(1).max(0xffffffff),
        uidValidity: z.number().int().min(1).max(0xffffffff),
      })
      .optional(),
    to: z.array(address).min(1).max(50),
    cc: z.array(address).max(50),
    bcc: z.array(address).max(50),
    subject: z
      .string()
      .max(998)
      .refine((value) => !/\p{Cc}/u.test(value)),
    text: z
      .string()
      .max(64 * 1024)
      .refine((value) => !value.includes('\0') && Buffer.byteLength(value, 'utf8') <= 64 * 1024),
    attachments: z.array(z.strictObject({ fileId: id, version: id })).max(10),
  })
  .refine(({ action, sourceMessage }) => (action === 'send' ? !sourceMessage : !!sourceMessage));

type SendInput = PrivateEmailSendToolInput;
type SendResult =
  | {
      ok: true;
      status: 'sent';
      sentReference: {
        folder: string;
        uid: string;
        uidValidity: string;
        mailboxId: string;
        mailboxRevision: number;
      };
    }
  | { ok: false; code: string };
const sentPreviewSchema = z.strictObject({
  folder: z
    .string()
    .min(1)
    .max(255)
    .refine((value) => !/\p{Cc}/u.test(value)),
  uid: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .refine((value) => Number(value) <= 0xffffffff),
  uidValidity: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .refine((value) => Number(value) <= 0xffffffff),
  mailboxId: z.string().regex(/^[a-f0-9]{24}$/),
  mailboxRevision: z.number().int().positive().safe(),
});
const sentReferenceMarker = 'EMAIL_SENT_REFERENCE ';

function acceptedOutcome(output: string): boolean {
  const status = output.split('\n', 1)[0];
  return status === 'EMAIL_SEND_ACCEPTED' || status === 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED';
}

/** Apply the exact MCP schema before any host resolver consumes tool arguments. */
export function parsePrivateEmailSendToolInput(value: unknown): PrivateEmailSendToolInput {
  return inputSchema.parse(value);
}
export type PrivateEmailSendAssistantPort = {
  /** Must check current USE, READ and send authorization for the request. */
  authorize: () => Promise<void>;
  canUseContext: (projectId: string | null, conversationId: string) => Promise<boolean>;
  /** Request-bound host resolves owner, mailbox, sender, files, CRS and approval. */
  send: (input: SendInput, invocation: unknown, signal: AbortSignal) => Promise<SendResult>;
};
const safeCodes = new Set([
  'EMAIL_SEND_INVALID',
  'EMAIL_SEND_ACCESS_DENIED',
  'EMAIL_SEND_POLICY_DENIED',
  'EMAIL_SEND_APPROVAL_REQUIRED',
  'EMAIL_SEND_CONFLICT',
  'EMAIL_SEND_CANCELLED',
  'EMAIL_SEND_OUTCOME_UNCERTAIN',
  'EMAIL_SEND_RETRYABLE',
  'EMAIL_SEND_FORWARD_UNAVAILABLE',
]);

export function registerPrivateEmailSendTool(
  server: McpServer,
  port: PrivateEmailSendAssistantPort,
  invocation: unknown,
  projectId: string | null,
  conversationId: string,
): void {
  const trustedInvocation = snapshotPrivateDraftInvocation(invocation);
  if (!trustedInvocation) throw new Error('EMAIL_SEND_INVOCATION_INVALID');
  server.registerTool(
    'private_email_send',
    {
      description:
        'Send email from the current private mailbox. Server policy and any required human approval apply. Never claim delivery if the outcome is uncertain.',
      inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (input, extra) => {
      let invokedSend = false;
      try {
        await port.authorize();
        if ((await port.canUseContext(projectId, conversationId)) !== true)
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_SEND_ACCESS_DENIED' }] };
        invokedSend = true;
        const result = await port.send(input, trustedInvocation, extra.signal);
        if (!result.ok)
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: safeCodes.has(result.code) ? result.code : 'EMAIL_SEND_OUTCOME_UNCERTAIN',
              },
            ],
          };
        if (result.status !== 'sent')
          return {
            isError: true,
            content: [{ type: 'text', text: 'EMAIL_SEND_OUTCOME_UNCERTAIN' }],
          };
        const sentPreview = sentPreviewSchema.safeParse(result.sentReference);
        if (!sentPreview.success)
          return {
            isError: true,
            content: [{ type: 'text', text: 'EMAIL_SEND_OUTCOME_UNCERTAIN' }],
          };
        return {
          content: [
            {
              type: 'text',
              text: `EMAIL_SEND_ACCEPTED\n${sentReferenceMarker}${JSON.stringify(sentPreview.data)}`,
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: invokedSend ? 'EMAIL_SEND_OUTCOME_UNCERTAIN' : 'EMAIL_SEND_ACCESS_DENIED',
            },
          ],
        };
      }
    },
  );
}

/** The host registers this only after private context, authorization and send service are ready. */
export function createPrivateEmailAssistantSendTool(
  port: PrivateEmailSendAssistantPort,
  projectId: string | null,
  conversationId: string,
): StructuredToolInterface {
  return tool(
    async (input, config) => {
      const invocation = snapshotPrivateDraftInvocation(config);
      const coordinates = z
        .object({ toolCall: z.object({ id: z.string().min(1) }) })
        .safeParse(config);
      if (!invocation || !coordinates.success) {
        if (coordinates.success)
          return new ToolMessage({
            tool_call_id: coordinates.data.toolCall.id,
            name: 'leaf_private_email_send',
            status: 'error',
            content: 'EMAIL_SEND_INVALID',
          });
        throw new Error('EMAIL_SEND_INVALID');
      }
      const server = new Server({ name: 'leaf-private-email-send', version: '1.0.0' });
      const client = new Client({ name: 'leaf-private-email-agent', version: '1.0.0' });
      let invokedTool = false;
      let outcome = 'EMAIL_SEND_FAILED';
      let failed = true;
      try {
        registerPrivateEmailSendTool(server, port, invocation, projectId, conversationId);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        invokedTool = true;
        const response = await client.callTool(
          { name: 'private_email_send', arguments: input },
          undefined,
          { signal: config?.signal },
        );
        const items = z
          .array(z.object({ type: z.literal('text'), text: z.string() }).passthrough())
          .safeParse(response.content);
        outcome = items.success
          ? items.data.map((item) => item.text).join('\n') || 'EMAIL_SEND_OUTCOME_UNCERTAIN'
          : 'EMAIL_SEND_OUTCOME_UNCERTAIN';
        failed = response.isError === true || !acceptedOutcome(outcome);
      } catch {
        outcome = invokedTool ? 'EMAIL_SEND_OUTCOME_UNCERTAIN' : 'EMAIL_SEND_FAILED';
      }
      const cleanup = await Promise.allSettled([client.close(), server.close()]);
      if (cleanup.some((entry) => entry.status === 'rejected')) {
        if (acceptedOutcome(outcome)) {
          outcome = `EMAIL_SEND_ACCEPTED_CLEANUP_FAILED${outcome.slice('EMAIL_SEND_ACCEPTED'.length)}`;
          failed = false;
        } else {
          outcome = 'EMAIL_SEND_OUTCOME_UNCERTAIN';
          failed = true;
        }
      }
      return new ToolMessage({
        tool_call_id: coordinates.data.toolCall.id,
        name: 'leaf_private_email_send',
        status: failed ? 'error' : 'success',
        content: outcome,
      });
    },
    {
      name: 'leaf_private_email_send',
      description:
        'Send from the current private mailbox with CRS and required human approval. An uncertain outcome must not be resent as a new action. EMAIL_SEND_ACCEPTED_CLEANUP_FAILED means the provider accepted the message; do not resend it.',
      schema: inputSchema,
    },
  );
}
