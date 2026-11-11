import { z } from 'zod';
import { toJsonSchema } from '@librechat/agents';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailDraftAssistantPort } from './draftMcp';
import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type { PrivateEmailToolInput } from './input';
import { createPrivateEmailAssistantReadTool } from './assistantTools';
import { createPrivateEmailAssistantDraftTool } from './draftMcp';
import { safeText, imapIdentity, emailSearchDate } from './input';
import { createPrivateEmailAssistantSendTool } from './sendMcp';
import { FoundationError } from '../foundation/types';
import { privateEmailDraftSchema } from './draft';

export const privateEmailSearchCapabilityId = 'rc.email.message.search';
export const privateEmailReadCapabilityId = 'rc.email.message.read';
export const privateEmailDraftCreateCapabilityId = 'rc.email.draft.create';
export const privateEmailDraftUpdateCapabilityId = 'rc.email.draft.update';
export const privateEmailSendCapabilityId = 'rc.email.message.send';

type CapabilityDescriptor = {
  id: string;
  revision: number;
  source: string;
  groupId: string;
  tool: string;
  description: string;
  parameters: ReturnType<typeof toJsonSchema>;
};

type CapabilityResolver = (groupId: string) => Promise<CapabilityDescriptor>;

/** Request-owned capability descriptors; actual reads use the same reauthorizing MCP tool. */
export function createPrivateEmailReadCapabilities(options: {
  port: PrivateEmailAssistantPort;
  projectId: string | null;
  conversationId: string;
  groupId: string;
  maxResultChars: number;
  /** Rechecks the separately stored PMS group binding for this conversation. */
  isGroupAllowed: (scope: {
    groupId: string;
    projectId: string | null;
    conversationId: string;
  }) => Promise<boolean>;
}): {
  tools: readonly [StructuredToolInterface, StructuredToolInterface];
  resolvers: Map<string, CapabilityResolver>;
} {
  const { port, projectId, conversationId, groupId } = options;
  const scope = Object.freeze({ groupId, projectId, conversationId });
  const readTool = createPrivateEmailAssistantReadTool(
    port,
    projectId,
    conversationId,
    options.maxResultChars,
  );
  const execute = async (input: PrivateEmailToolInput) => {
    if (!(await options.isGroupAllowed(scope))) return 'EMAIL_ACCESS_DENIED';
    const result = await readTool.invoke(input);
    if (!(await options.isGroupAllowed(scope))) return 'EMAIL_ACCESS_DENIED';
    return result;
  };
  const searchTool = tool(
    async (input) => execute({ operation: 'search', includeSourceIdentity: true, ...input }),
    {
      name: 'leaf_private_email_search',
      description:
        'Search the current user’s private mailbox by optional text and/or calendar dates. Use since (inclusive) and before (exclusive), both YYYY-MM-DD, for last week or any date range; omit query for all mail in that range. Never put date operators into query: it is literal subject/sender/body text. To identify important mail, search the date range then read relevant messages; importance is an analysis, not a required keyword. The response includes uidValidity: pass it to the first and subsequent batch reads; on EMAIL_SOURCE_STALE re-search instead of retrying old UIDs. Report searchSummary.returnedCount and searchSummary.hasMore; do not recount or claim a total when hasMore is true.',
      schema: z.strictObject({
        folder: safeText(255),
        query: safeText(256).optional(),
        since: emailSearchDate.optional(),
        before: emailSearchDate.optional(),
      }),
    },
  );
  const messageTool = tool(
    async (input) => execute({ operation: 'uids' in input ? 'read_many' : 'read', ...input }),
    {
      name: 'leaf_private_email_message_read',
      description:
        'Read messages in the current user’s private mailbox. Supply exactly one of uid (single full message) or uids (batch of up to 10). Pass uidValidity from the latest search result for a guarded single read. Every batch must include uidValidity from the latest search response; later batches must use the epoch returned by the previous batch. A changed folder epoch is rejected so old UIDs cannot identify different messages. Batch reads return compact headers and up to 1 KiB of each body; attachment metadata and recipient headers are omitted. bodyTruncated marks incomplete evidence, so read a full individual message when needed. Do not repeat an unchanged Hub contract lookup in the same turn.',
      schema: z
        .strictObject({
          folder: safeText(255),
          uid: imapIdentity.optional(),
          uids: z.array(imapIdentity).min(1).max(10).optional(),
          bodyMaxBytes: z.number().int().min(1).max(1024).optional(),
          uidValidity: imapIdentity.optional(),
        })
        .superRefine((input, ctx) => {
          if (
            (input.uid === undefined) === (input.uids === undefined) ||
            (input.uids && new Set(input.uids).size !== input.uids.length) ||
            (input.uids !== undefined && input.uidValidity === undefined) ||
            (!input.uids && input.bodyMaxBytes !== undefined)
          )
            ctx.addIssue({
              code: 'custom',
              message: 'Supply exactly one of uid or unique uids; batches require uidValidity',
            });
        }),
    },
  );
  const resolve =
    (id: string, selectedTool: typeof searchTool | typeof messageTool) =>
    async (requestedGroupId: string): Promise<CapabilityDescriptor> => {
      if (requestedGroupId !== groupId) throw new FoundationError('LEAF_FEATURE_DENIED');
      if (!(await options.isGroupAllowed(scope))) throw new FoundationError('LEAF_FEATURE_DENIED');
      await port.authorizeRead();
      if (!(await port.canUseContext(projectId, conversationId)))
        throw new FoundationError('LEAF_FEATURE_DENIED');
      const context = await port.resolveContext(projectId, conversationId);
      if (
        context.actor.surface !== 'ai' ||
        context.actor.projectId !== projectId ||
        context.actor.conversationId !== conversationId ||
        !context.actor.userId ||
        !context.actor.tenantId ||
        !context.mailboxId
      )
        throw new FoundationError('LEAF_FEATURE_DENIED');
      const identity = { ...context.actor, mailboxId: context.mailboxId };
      await port.authorizeRead();
      if (!(await port.canUseContext(projectId, conversationId)))
        throw new FoundationError('LEAF_FEATURE_DENIED');
      const current = await port.resolveContext(projectId, conversationId);
      if (
        current.mailboxId !== identity.mailboxId ||
        current.actor.userId !== identity.userId ||
        current.actor.tenantId !== identity.tenantId ||
        current.actor.sessionId !== identity.sessionId ||
        current.actor.surface !== identity.surface ||
        current.actor.projectId !== identity.projectId ||
        current.actor.conversationId !== identity.conversationId
      )
        throw new FoundationError('LEAF_FEATURE_DENIED');
      if (!(await options.isGroupAllowed(scope))) throw new FoundationError('LEAF_FEATURE_DENIED');
      return {
        id,
        revision: id === privateEmailSearchCapabilityId ? 4 : 2,
        source: 'private-email:mcp',
        groupId,
        tool: selectedTool.name,
        description: selectedTool.description,
        parameters: toJsonSchema(selectedTool.schema),
      };
    };
  return {
    tools: [searchTool, messageTool] as const,
    resolvers: new Map([
      [privateEmailSearchCapabilityId, resolve(privateEmailSearchCapabilityId, searchTool)],
      [privateEmailReadCapabilityId, resolve(privateEmailReadCapabilityId, messageTool)],
    ]),
  };
}

/** Same Hub resolver contract as the host; write tools retain native approval and grant handling. */
export function createPrivateEmailCapabilities(
  options: Parameters<typeof createPrivateEmailReadCapabilities>[0] & {
    draftPort?: PrivateEmailDraftAssistantPort;
    /** Omit create discovery when the current request only has UPDATE permission. */
    draftCreateAllowed?: boolean;
    sendPort?: PrivateEmailSendAssistantPort;
  },
): { tools: StructuredToolInterface[]; resolvers: Map<string, CapabilityResolver> } {
  const read = createPrivateEmailReadCapabilities(options);
  const tools: StructuredToolInterface[] = [...read.tools];
  const resolvers: Map<string, CapabilityResolver> = new Map(read.resolvers);
  const authorizeContext = async () => {
    // Reuse discovery's exact owner/session/Project binding checks at execution as well.
    const resolve = read.resolvers.get(privateEmailReadCapabilityId);
    if (!resolve) throw new FoundationError('LEAF_FEATURE_DENIED');
    await resolve(options.groupId);
  };
  const register = (
    id: string,
    selectedTool: StructuredToolInterface,
    authorizeWrite: () => Promise<void>,
    parameters: CapabilityDescriptor['parameters'] = toJsonSchema(selectedTool.schema),
  ): void => {
    if (!tools.includes(selectedTool)) tools.push(selectedTool);
    resolvers.set(id, async (groupId) => {
      if (groupId !== options.groupId) throw new FoundationError('LEAF_FEATURE_DENIED');
      await authorizeContext();
      await authorizeWrite();
      await authorizeContext();
      return {
        id,
        revision: 1,
        source: 'private-email:mcp',
        groupId,
        tool: selectedTool.name,
        description: selectedTool.description,
        parameters,
      };
    });
  };
  const draft = options.draftPort;
  if (draft) {
    const authorizeDraft = async (operation: 'create' | 'update') => {
      try {
        await authorizeContext();
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'LEAF_FEATURE_DENIED')
          throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
        throw error;
      }
      if (operation === 'create') await draft.authorizeCreate();
      else if (draft.authorizeUpdate) await draft.authorizeUpdate();
      else throw new FoundationError('LEAF_FEATURE_DENIED');
    };
    const selectedTool = createPrivateEmailAssistantDraftTool(
      {
        canUseContext: options.port.canUseContext,
        protectConversation: options.port.protectConversation,
        resolveContext: options.port.resolveContext,
        resolveOperationId: draft.resolveOperationId,
        write: draft.write,
      },
      options.projectId,
      options.conversationId,
      authorizeDraft,
    );
    if (options.draftCreateAllowed !== false) {
      register(
        privateEmailDraftCreateCapabilityId,
        selectedTool,
        () => authorizeDraft('create'),
        toJsonSchema(privateEmailDraftSchema.options[0].omit({ operationId: true })),
      );
    }
    if (draft.authorizeUpdate) {
      register(
        privateEmailDraftUpdateCapabilityId,
        selectedTool,
        () => authorizeDraft('update'),
        toJsonSchema(privateEmailDraftSchema.options[1].omit({ operationId: true })),
      );
    }
  }
  const sender = options.sendPort;
  if (sender) {
    const authorizeSend = async () => {
      await authorizeContext();
      await sender.authorize();
    };
    const selectedTool = createPrivateEmailAssistantSendTool(
      {
        authorize: authorizeSend,
        canUseContext: async (projectId, conversationId) =>
          (await sender.canUseContext(projectId, conversationId)) === true &&
          (await options.port.canUseContext(projectId, conversationId)) === true &&
          (await options.port.protectConversation(projectId, conversationId)) === true,
        send: sender.send,
      },
      options.projectId,
      options.conversationId,
    );
    register(privateEmailSendCapabilityId, selectedTool, authorizeSend);
  }
  return { tools, resolvers };
}
