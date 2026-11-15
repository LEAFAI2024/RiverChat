import { toJsonSchema } from '@librechat/agents';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { FilexActorRequest, FilexDependencies } from '../filex';
import type { CapabilityResolver } from '../capabilities/catalog';
import type { FilexDocumentParser } from './tools';
import {
  createFilexAssistantReader,
  createFilexAssistantTools,
  filexReadCapabilities,
} from './tools';
import { authorizeFilexProject, FilexAccessError } from '../filex';
import { FoundationError } from '../foundation/types';

export interface FilexCapabilityOptions {
  dependencies: FilexDependencies;
  request: FilexActorRequest;
  authorizeGroup: (groupId: string) => Promise<void>;
  resolvers: Map<string, CapabilityResolver>;
  maxResultChars: number;
  parseDocument: FilexDocumentParser;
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
  for (const definition of filexReadCapabilities) {
    const tool = tools.find((item) => item.name === definition.tool);
    if (!tool) throw new Error('FILEX_TOOL_REGISTRATION_INVALID');
    options.resolvers.set(definition.id, async (groupId) => {
      await options.authorizeGroup(groupId);
      const { binding } = await authorizeFilexProject(
        options.dependencies,
        options.request,
        groupId,
      ).catch((error: unknown) => {
        if (error instanceof FilexAccessError) throw new FoundationError('PERMISSION_DENIED');
        throw error;
      });
      if (!options.dependencies.getSecret(binding.tokenEnv))
        throw new FoundationError('PERMISSION_DENIED');
      return {
        id: definition.id,
        revision: 1,
        source: definition.source,
        groupId,
        tool: tool.name,
        description: tool.description,
        parameters: toJsonSchema(tool.schema),
        verification: 'provider_identity_acl_and_root_rechecked_on_invocation',
      };
    });
  }
  return tools;
}
