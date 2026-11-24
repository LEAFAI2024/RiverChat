import { toJsonSchema } from '@librechat/agents';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { FilexActionInput, FilexActionOperation } from './actions';
import type { FilexActorRequest, FilexDependencies } from '../filex';
import type { CapabilityResolver } from '../capabilities/catalog';
import type { FilexOperations } from './operations';
import type { FilexDocumentParser } from './tools';
import {
  createFilexAssistantReader,
  createFilexAssistantTools,
  filexReadCapabilities,
} from './tools';
import { createFilexActionTools, filexActionCapabilities } from './actions';
import { authorizeFilexProject, FilexAccessError } from '../filex';
import { FoundationError } from '../foundation/types';

export interface FilexCapabilityOptions {
  dependencies: FilexDependencies;
  request: FilexActorRequest;
  authorizeGroup: (groupId: string) => Promise<void>;
  resolvers: Map<string, CapabilityResolver>;
  maxResultChars: number;
  parseDocument: FilexDocumentParser;
  operations?: FilexOperations;
  invokeAction?: (
    operation: FilexActionOperation,
    input: FilexActionInput,
  ) => ReturnType<FilexOperations['execute']>;
}

/** True only for tool names registered by the FileX capability runtime. */
export function isFilexCapabilityToolName(toolName: unknown): toolName is string {
  return (
    typeof toolName === 'string' &&
    [...filexReadCapabilities, ...filexActionCapabilities].some(
      (capability) => capability.tool === toolName,
    )
  );
}

export function requireFilexConversationGroup(
  scope: { type?: unknown; groupIds?: unknown } | undefined,
  groupId: string,
): void {
  if (
    scope?.type !== 'single' ||
    !Array.isArray(scope.groupIds) ||
    scope.groupIds.length !== 1 ||
    scope.groupIds[0] !== groupId
  )
    throw new FoundationError('PERMISSION_DENIED');
}

/** Register in the existing Hub; discovery does not perform four provider health checks. */
export function createFilexCapabilityTools(
  options: FilexCapabilityOptions,
): StructuredToolInterface[] {
  const read = createFilexAssistantReader(
    options.dependencies,
    () => options.request,
    options.parseDocument,
  );
  const tools = createFilexAssistantTools(async (operation, input) => {
    await options.authorizeGroup(input.groupId);
    return read(operation, input);
  }, options.maxResultChars);
  if (options.operations && options.invokeAction)
    tools.push(...createFilexActionTools(options.invokeAction, options.maxResultChars));
  for (const definition of filexReadCapabilities) {
    const tool = tools.find((item) => item.name === definition.tool);
    if (!tool) throw new Error('FILEX_TOOL_REGISTRATION_INVALID');
    options.resolvers.set(definition.id, async (groupId) => {
      await options.authorizeGroup(groupId);
      await authorizeFilexProject(options.dependencies, options.request, groupId).catch(
        (error: unknown) => {
          if (error instanceof FilexAccessError) throw new FoundationError('PERMISSION_DENIED');
          throw error;
        },
      );
      return {
        id: definition.id,
        revision: 3,
        source: definition.source,
        groupId,
        tool: tool.name,
        description: tool.description,
        parameters: toJsonSchema(tool.schema),
        verification: 'provider_identity_acl_and_root_rechecked_on_invocation',
      };
    });
  }
  for (const definition of filexActionCapabilities) {
    const actionTool = tools.find((item) => item.name === definition.tool);
    if (!actionTool) continue;
    let verification = 'human_approval_and_provider_identity_acl_rechecked_on_invocation';
    if (definition.operation === 'status') {
      verification = 'provider_identity_acl_and_observed_operation_rechecked_on_invocation';
    } else if (definition.operation === 'create') {
      verification = 'provider_identity_acl_no_overwrite_and_sha256_readback';
    }
    options.resolvers.set(definition.id, async (groupId) => {
      await options.authorizeGroup(groupId);
      await authorizeFilexProject(options.dependencies, options.request, groupId).catch(
        (error: unknown) => {
          if (error instanceof FilexAccessError) throw new FoundationError('PERMISSION_DENIED');
          throw error;
        },
      );
      return {
        id: definition.id,
        revision: 1,
        source: definition.source,
        groupId,
        tool: actionTool.name,
        description: actionTool.description,
        parameters: toJsonSchema(actionTool.schema),
        verification,
      };
    });
  }
  return tools;
}
