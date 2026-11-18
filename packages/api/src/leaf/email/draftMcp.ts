import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as Server } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailActor } from './private';
import { snapshotPrivateDraftInvocation } from './draftInvocation';
import { LeafFeatureError } from '../features/permissions';
import { privateEmailDraftSchema } from './draft';

type Result =
  | {
      ok: true;
      draft: { uid: number; uidValidity: number; folder?: string };
      mailboxRevision?: number;
    }
  | { ok: false; code: string };
type DraftContext = { actor: PrivateEmailActor; mailboxId: string };
type Dependencies = {
  resolveContext: () => Promise<DraftContext>;
  /** Resolve the ID from a durable server-owned action, never from model input. */
  resolveOperationId: (context: DraftContext, operation: 'create' | 'update') => Promise<string>;
  write: (
    actor: PrivateEmailActor,
    mailboxId: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<Result>;
};
/** Trusted request-bound host only; never populate this from model arguments. */
export type PrivateEmailDraftAssistantPort = {
  authorizeCreate: () => Promise<void>;
  authorizeUpdate?: () => Promise<void>;
  resolveOperationId: (
    config: unknown,
    context: DraftContext,
    operation?: 'create' | 'update',
  ) => Promise<string>;
  write: Dependencies['write'];
};
// Providers require an object at the function-schema root. Keep operation
// invariants in validation rather than a root-level discriminated union.
const assistantDraftSchema = z
  .strictObject({
    ...privateEmailDraftSchema.options[0].omit({ operationId: true }).shape,
    operation: z.enum(['create', 'update']),
    previous: privateEmailDraftSchema.options[1].shape.previous.optional(),
  })
  .superRefine((input, context) => {
    if ((input.operation === 'update') !== (input.previous !== undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['previous'],
        message: 'Previous draft identity is required only for update.',
      });
    }
  });
const safeCodes = new Set([
  'EMAIL_DRAFT_INVALID',
  'EMAIL_DRAFT_UPDATE_UNSUPPORTED',
  'EMAIL_DRAFT_ACCESS_DENIED',
  'EMAIL_DRAFT_CONFLICT',
  'EMAIL_DRAFT_CANCELLED',
  'EMAIL_DRAFT_OUTCOME_UNCERTAIN',
]);
const receipt = z.strictObject({
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
  folder: z.string().min(1).max(1024).optional(),
});

async function closeMcp(client: Client, server: Server): Promise<void> {
  const cleanup = await Promise.allSettled([client.close(), server.close()]);
  if (cleanup.some((entry) => entry.status === 'rejected'))
    throw new Error('EMAIL_MCP_CLEANUP_FAILED');
}

/** Each server is bound by its host to the authenticated user and private conversation. */
export function registerPrivateEmailDraftTool(server: McpServer, deps: Dependencies): void {
  server.registerTool(
    'private_email_draft',
    {
      description:
        'Save or update an email as a draft only when the user explicitly wants it kept unsent. For a normal request to write or draft an email as part of communication, use private_email_send so CRS can decide whether to send it or hold it for review. This tool only saves the mailbox draft; it does not assess CRS or send email.',
      inputSchema: assistantDraftSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (input, extra) => {
      try {
        const { actor, mailboxId } = await deps.resolveContext();
        if (
          actor.surface !== 'ai' ||
          (actor.projectId !== null &&
            (typeof actor.projectId !== 'string' ||
              !actor.projectId.trim() ||
              actor.projectId.trim() !== actor.projectId)) ||
          !actor.conversationId ||
          !mailboxId
        ) {
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_DRAFT_ACCESS_DENIED' }] };
        }
        const operationId = z
          .string()
          .uuid()
          .safeParse(await deps.resolveOperationId({ actor, mailboxId }, input.operation));
        if (!operationId.success)
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_DRAFT_FAILED' }] };
        if (extra.signal.aborted)
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_DRAFT_CANCELLED' }] };
        const result = await deps.write(
          actor,
          mailboxId,
          { ...input, operationId: operationId.data },
          extra.signal,
        );
        if (!result.ok) {
          const code = safeCodes.has(result.code) ? result.code : 'EMAIL_DRAFT_FAILED';
          return { isError: true, content: [{ type: 'text', text: code }] };
        }
        const parsed = receipt.safeParse(result.draft);
        if (!parsed.success)
          return { isError: true, content: [{ type: 'text', text: 'EMAIL_DRAFT_FAILED' }] };
        const { folder, ...message } = parsed.data;
        const preview =
          folder && result.mailboxRevision
            ? {
                folder,
                mailboxId,
                mailboxRevision: result.mailboxRevision,
                projectId: actor.projectId,
                conversationId: actor.conversationId,
              }
            : undefined;
        return {
          content: [
            { type: 'text', text: JSON.stringify({ ...message, ...(preview && { preview }) }) },
          ],
        };
      } catch (error) {
        const denied =
          (error instanceof LeafFeatureError && error.status === 403) ||
          (error instanceof Error && error.message === 'EMAIL_DRAFT_ACCESS_DENIED');
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: denied ? 'EMAIL_DRAFT_ACCESS_DENIED' : 'EMAIL_DRAFT_FAILED',
            },
          ],
        };
      }
    },
  );
}

/** Establish durable privacy on invocation before creating or modifying a mailbox draft. */
export function createPrivateEmailAssistantDraftTool(
  port: Pick<
    PrivateEmailAssistantPort,
    'canUseContext' | 'resolveContext' | 'protectConversation'
  > &
    Pick<PrivateEmailDraftAssistantPort, 'write' | 'resolveOperationId'>,
  projectId: string | null,
  conversationId: string,
  authorizeOperation: (operation: 'create' | 'update') => Promise<void>,
): StructuredToolInterface {
  return tool(
    async (input, config) => {
      const invocation = snapshotPrivateDraftInvocation(config);
      const signal = config?.signal;
      const server = new Server({ name: 'riverchat-private-email', version: '1.0.0' });
      const client = new Client({ name: 'riverchat-private-email-agent', version: '1.0.0' });
      try {
        const check = async () => {
          await authorizeOperation(input.operation);
          if (!(await port.canUseContext(projectId, conversationId)))
            throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
          if (!(await port.protectConversation(projectId, conversationId)))
            throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
        };
        await check();
        registerPrivateEmailDraftTool(server, {
          resolveOperationId: (context, operation) =>
            port.resolveOperationId(invocation, context, operation),
          resolveContext: async () => {
            await check();
            const context = await port.resolveContext(projectId, conversationId);
            if (
              context.actor.projectId !== projectId ||
              context.actor.conversationId !== conversationId
            )
              throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
            return context;
          },
          write: async (actor, mailboxId, draft, signal) => {
            await check();
            const result = await port.write(actor, mailboxId, draft, signal);
            await check();
            return result;
          },
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const response = await client.callTool(
          { name: 'private_email_draft', arguments: input },
          undefined,
          { signal },
        );
        const content = z
          .array(z.object({ type: z.literal('text'), text: z.string() }).passthrough())
          .safeParse(response.content);
        if (!content.success) return 'EMAIL_DRAFT_FAILED';
        return content.data.map((item) => item.text).join('\n') || 'EMAIL_DRAFT_FAILED';
      } catch (error) {
        if (
          (error instanceof LeafFeatureError && error.status === 403) ||
          (error instanceof Error && error.message === 'EMAIL_DRAFT_ACCESS_DENIED')
        ) {
          return 'EMAIL_DRAFT_ACCESS_DENIED';
        }
        return 'EMAIL_DRAFT_FAILED';
      } finally {
        await closeMcp(client, server);
      }
    },
    {
      name: 'leaf_private_email_draft',
      description:
        'Save or update an email as a draft only when the user explicitly wants it kept unsent. For a normal request to write or draft an email as part of communication, use leaf_private_email_send so CRS can decide whether to send it or hold it for review. This tool only saves the mailbox draft; it does not assess CRS or send email.',
      schema: assistantDraftSchema,
    },
  );
}
