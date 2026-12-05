import { z } from 'zod';
import { toJsonSchema } from '@librechat/agents';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { CapabilityResolver as HubCapabilityResolver } from '../capabilities/catalog';
import type { RequestCapabilityScope } from '../capabilities/request';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailDraftAssistantPort } from './draftMcp';
import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type { AuthContext } from '../foundation/types';
import type { PrivateEmailToolInput } from './input';
import { createPrivateEmailAssistantReadTool } from './assistantTools';
import { registerOutboundCapability } from '../capabilities/outbound';
import { createPrivateEmailAssistantDraftTool } from './draftMcp';
import { safeText, imapIdentity, emailSearchDate } from './input';
import { createPrivateEmailAssistantSendTool } from './sendMcp';
import { PRIVATE_EMAIL_READ_TOOL_NAMES } from './toolNames';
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

type EmailCapabilityResolver = HubCapabilityResolver;

type EmailExecutionConfig = Parameters<StructuredToolInterface['invoke']>[1];

export const privateEmailHubBatchReadRevision = 3;
export const privateEmailHubBatchReadInputSchema = z
  .strictObject({
    folder: safeText(255),
    uids: z.array(imapIdentity).min(1).max(50),
    uidValidity: imapIdentity,
    bodyMaxBytes: z.number().int().min(1).max(16384).optional(),
  })
  .superRefine(({ uids }, ctx) => {
    if (new Set(uids).size !== uids.length) {
      ctx.addIssue({ code: 'custom', path: ['uids'], message: 'Supply unique message UIDs' });
    }
  });

/** Request-owned capability descriptors; actual reads use the same reauthorizing MCP tool. */
export function createPrivateEmailReadCapabilities(options: {
  port: PrivateEmailAssistantPort;
  projectId: string | null;
  conversationId: string;
  groupId: string;
  maxResultChars: number;
  authorizeDispatch: (capabilityId: string, identity: AuthContext) => Promise<void>;
  /** Rechecks the separately stored PMS group binding for this conversation. */
  isGroupAllowed: (scope: {
    groupId: string;
    projectId: string | null;
    conversationId: string;
  }) => Promise<boolean>;
  hubReadOnly?: boolean;
}): {
  tools: readonly [StructuredToolInterface, StructuredToolInterface];
  resolvers: Map<string, EmailCapabilityResolver>;
} {
  const { port, projectId, conversationId, groupId } = options;
  const scope = Object.freeze({ groupId, projectId, conversationId });
  const readTool = createPrivateEmailAssistantReadTool(
    port,
    projectId,
    conversationId,
    options.maxResultChars,
  );
  const execute = async (input: PrivateEmailToolInput, config?: EmailExecutionConfig) => {
    const capabilityId =
      input.operation === 'search' ? privateEmailSearchCapabilityId : privateEmailReadCapabilityId;
    let identity: AuthContext;
    try {
      if (!port.resolveAuthContext) return 'EMAIL_ACCESS_DENIED';
      identity = await port.resolveAuthContext();
      await options.authorizeDispatch(capabilityId, identity);
      if (!(await options.isGroupAllowed(scope))) return 'EMAIL_ACCESS_DENIED';
    } catch {
      return 'EMAIL_ACCESS_DENIED';
    }
    const result = await readTool.invoke(input, config);
    try {
      await options.authorizeDispatch(capabilityId, identity);
      if (!(await options.isGroupAllowed(scope))) return 'EMAIL_ACCESS_DENIED';
    } catch {
      return 'EMAIL_ACCESS_DENIED';
    }
    return result;
  };
  const searchTool = tool(
    async (input, config) =>
      execute({ operation: 'search', includeSourceIdentity: true, ...input }, config),
    {
      name: PRIVATE_EMAIL_READ_TOOL_NAMES[0],
      description:
        'Search the current user’s private mailbox by optional text and/or calendar dates. Use since (inclusive) and before (exclusive), both YYYY-MM-DD, for last week or any date range; omit query for all mail in that range. Never put date operators into query: it is literal subject/sender/body text. If the response includes nextCursor, pass that value as cursor to continue; a stale cursor requires a fresh search. To identify important mail, search the date range then read relevant messages; importance is an analysis, not a required keyword. The response includes uidValidity: pass it to the first and subsequent batch reads; on EMAIL_SOURCE_STALE re-search instead of retrying old UIDs. Report searchSummary.returnedCount and searchSummary.hasMore; do not recount or claim a total when hasMore is true.',
      schema: z.strictObject({
        folder: safeText(255),
        query: safeText(256).optional(),
        since: emailSearchDate.optional(),
        before: emailSearchDate.optional(),
        cursor: z.string().min(1).max(2048).optional(),
      }),
    },
  );
  const legacyMessageTool = () =>
    tool(
      async (input, config) =>
        execute({ operation: input.uids ? 'read_many' : 'read', ...input }, config),
      {
        name: PRIVATE_EMAIL_READ_TOOL_NAMES[1],
        description:
          'Read messages in the current user’s private mailbox. Supply exactly one of uid (single full message) or uids (batch). Multiple selected messages should use one uids call and one mailbox session. For importance triage, prefer small batches with bodyMaxBytes=2048; bodyTruncated marks incomplete evidence, so read a full individual message when needed. Use the search response uidValidity on the first batch; batch returns uidValidity, so pass it on later batches to reject a reset folder. bodyMaxBytes and uidValidity are batch-only. Do not repeat an unchanged Hub contract lookup in the same turn.',
        schema: z
          .strictObject({
            folder: safeText(255),
            uid: imapIdentity.optional(),
            uids: z.array(imapIdentity).min(1).max(50).optional(),
            bodyMaxBytes: z.number().int().min(1).max(16384).optional(),
            uidValidity: imapIdentity.optional(),
          })
          .superRefine((input, ctx) => {
            if (
              (input.uid === undefined) === (input.uids === undefined) ||
              (input.uids !== undefined && input.uidValidity === undefined) ||
              (input.uids && new Set(input.uids).size !== input.uids.length) ||
              (!input.uids && (input.bodyMaxBytes !== undefined || input.uidValidity !== undefined))
            )
              ctx.addIssue({
                code: 'custom',
                message:
                  'Supply exactly one of uid or unique uids; batches require the search UID epoch',
              });
          }),
      },
    );
  const messageTool = options.hubReadOnly
    ? tool(async (input, config) => execute({ ...input, operation: 'read_many' }, config), {
        name: PRIVATE_EMAIL_READ_TOOL_NAMES[1],
        description:
          'Read 1 to 50 selected messages in the current user’s private mailbox. Use unique uids and the folder and uidValidity from the current search result. For one message, provide a one-element uids list. On EMAIL_SOURCE_STALE, search again before reading. Optionally bound each body with bodyMaxBytes.',
        schema: privateEmailHubBatchReadInputSchema,
      })
    : legacyMessageTool();
  const readRevision = options.hubReadOnly ? privateEmailHubBatchReadRevision : 2;
  const resolve =
    (id: string, selectedTool: typeof searchTool | typeof messageTool) =>
    async (
      requestedGroupId: string,
      resolution?: Parameters<HubCapabilityResolver>[1],
    ): Promise<CapabilityDescriptor> => {
      if (requestedGroupId !== groupId) throw new FoundationError('LEAF_FEATURE_DENIED');
      if (!(await options.isGroupAllowed(scope))) throw new FoundationError('LEAF_FEATURE_DENIED');
      await port.authorizeRead();
      if (!(await port.canUseContext(projectId, conversationId)))
        throw new FoundationError('LEAF_FEATURE_DENIED');
      const context = await port.resolveContext(projectId, conversationId);
      if (resolution?.authorize) {
        if (!port.resolveAuthContext) throw new FoundationError('LEAF_FEATURE_DENIED');
        const authenticated = await resolution.authorize();
        const current = await port.resolveAuthContext();
        if (
          authenticated.tenantId !== current.tenantId ||
          authenticated.riverUserId !== current.riverUserId ||
          authenticated.leafUserId !== current.leafUserId ||
          authenticated.sessionId !== current.sessionId ||
          current.tenantId !== context.actor.tenantId ||
          current.riverUserId !== context.actor.userId ||
          current.sessionId !== context.actor.sessionId
        )
          throw new FoundationError('LEAF_FEATURE_DENIED');
      }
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
        revision: id === privateEmailSearchCapabilityId ? 4 : readRevision,
        source: options.hubReadOnly ? 'private-email:local' : 'private-email:mcp',
        groupId,
        tool: selectedTool.name,
        description: selectedTool.description,
        parameters: toJsonSchema(selectedTool.schema),
      };
    };
  const resolvers = new Map<string, EmailCapabilityResolver>([
    [privateEmailSearchCapabilityId, resolve(privateEmailSearchCapabilityId, searchTool)],
    [privateEmailReadCapabilityId, resolve(privateEmailReadCapabilityId, messageTool)],
  ]);
  return {
    tools: [searchTool, messageTool] as const,
    resolvers,
  };
}

/** Same Hub resolver contract as the host; write tools retain native approval and grant handling. */
export function createPrivateEmailCapabilities(
  options: Omit<Parameters<typeof createPrivateEmailReadCapabilities>[0], 'authorizeDispatch'> & {
    draftPort?: PrivateEmailDraftAssistantPort;
    /** Omit create discovery when the current request only has UPDATE permission. */
    draftCreateAllowed?: boolean;
    sendPort?: PrivateEmailSendAssistantPort;
    /** The same per-request resolver map used by the Capability Hub. */
    resolvers: Map<string, HubCapabilityResolver>;
    /** Request-scoped Hub revalidation, repeated immediately before SMTP dispatch. */
    outbound: RequestCapabilityScope['outbound'];
  },
): { tools: StructuredToolInterface[]; resolvers: Map<string, HubCapabilityResolver> } {
  if (!(options.resolvers instanceof Map) || typeof options.outbound !== 'function')
    throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  const read = createPrivateEmailReadCapabilities({
    ...options,
    authorizeDispatch: async (id, identity): Promise<void> => {
      if (options.hubReadOnly) throw new FoundationError('LEAF_FEATURE_DENIED');
      const expected = read.resolvers.get(id);
      if (!expected || options.resolvers.get(id) !== expected)
        throw new FoundationError('LEAF_FEATURE_DENIED');
      await options.outbound(id)(options.groupId, { authorize: async () => identity });
      if (options.resolvers.get(id) !== expected) throw new FoundationError('LEAF_FEATURE_DENIED');
    },
  });
  const tools: StructuredToolInterface[] = [...read.tools];
  const { resolvers, draftPort: draft, sendPort: sender } = options;
  const registerDraftCreate = draft != null && options.draftCreateAllowed !== false;
  const registerDraftUpdate = draft?.authorizeUpdate != null;
  const ids = options.hubReadOnly ? [] : [...read.resolvers.keys()];
  if (registerDraftCreate) ids.push(privateEmailDraftCreateCapabilityId);
  if (registerDraftUpdate) ids.push(privateEmailDraftUpdateCapabilityId);
  if (sender) ids.push(privateEmailSendCapabilityId);
  if (ids.some((id) => resolvers.has(id)))
    throw new FoundationError('CAPABILITY_HUB_REGISTRATION_INVALID');

  if (!options.hubReadOnly) {
    for (const [id, resolver] of read.resolvers)
      registerOutboundCapability(resolvers, id, resolver);
  }
  const authorizeContext = async (resolution?: Parameters<HubCapabilityResolver>[1]) => {
    // Reuse discovery's exact owner/session/Project binding checks at execution as well.
    const resolve = read.resolvers.get(privateEmailReadCapabilityId);
    if (!resolve) throw new FoundationError('LEAF_FEATURE_DENIED');
    await resolve(options.groupId, resolution);
  };
  const register = (
    id: string,
    selectedTool: StructuredToolInterface,
    authorizeWrite: () => Promise<void>,
    parameters: CapabilityDescriptor['parameters'] = toJsonSchema(selectedTool.schema),
  ): void => {
    if (!tools.includes(selectedTool)) tools.push(selectedTool);
    registerOutboundCapability(resolvers, id, async (groupId, resolution) => {
      if (groupId !== options.groupId) throw new FoundationError('LEAF_FEATURE_DENIED');
      await authorizeContext(resolution);
      await authorizeWrite();
      await authorizeContext(resolution);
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
  if (draft) {
    const draftResolvers = new Map<string, HubCapabilityResolver>();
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
    const authorizeDraftFromHub = async (operation: 'create' | 'update') => {
      const id =
        operation === 'create'
          ? privateEmailDraftCreateCapabilityId
          : privateEmailDraftUpdateCapabilityId;
      try {
        const expected = draftResolvers.get(id);
        if (!expected || resolvers.get(id) !== expected || !options.port.resolveAuthContext)
          throw new FoundationError('LEAF_FEATURE_DENIED');
        const identity = await options.port.resolveAuthContext();
        await options.outbound(id)(options.groupId, { authorize: async () => identity });
        if (resolvers.get(id) !== expected) throw new FoundationError('LEAF_FEATURE_DENIED');
      } catch {
        throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
      }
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
      authorizeDraftFromHub,
    );
    if (registerDraftCreate) {
      register(
        privateEmailDraftCreateCapabilityId,
        selectedTool,
        () => authorizeDraft('create'),
        toJsonSchema(privateEmailDraftSchema.options[0].omit({ operationId: true })),
      );
      draftResolvers.set(
        privateEmailDraftCreateCapabilityId,
        resolvers.get(privateEmailDraftCreateCapabilityId)!,
      );
    }
    if (registerDraftUpdate) {
      register(
        privateEmailDraftUpdateCapabilityId,
        selectedTool,
        () => authorizeDraft('update'),
        toJsonSchema(privateEmailDraftSchema.options[1].omit({ operationId: true })),
      );
      draftResolvers.set(
        privateEmailDraftUpdateCapabilityId,
        resolvers.get(privateEmailDraftUpdateCapabilityId)!,
      );
    }
  }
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
        bindCapabilityAuthorization: sender.bindCapabilityAuthorization,
        send: sender.send,
      },
      options.projectId,
      options.conversationId,
    );
    register(privateEmailSendCapabilityId, selectedTool, authorizeSend);
    const registeredSend = resolvers.get(privateEmailSendCapabilityId);
    sender.bindCapabilityAuthorization(async () => {
      if (!registeredSend || resolvers.get(privateEmailSendCapabilityId) !== registeredSend)
        throw new FoundationError('LEAF_FEATURE_DENIED');
      await options.outbound(privateEmailSendCapabilityId)(options.groupId, {
        authorize: async () => {
          if (!options.port.resolveAuthContext) throw new FoundationError('LEAF_FEATURE_DENIED');
          return options.port.resolveAuthContext();
        },
      });
      if (resolvers.get(privateEmailSendCapabilityId) !== registeredSend)
        throw new FoundationError('LEAF_FEATURE_DENIED');
    });
  }
  return { tools, resolvers };
}
