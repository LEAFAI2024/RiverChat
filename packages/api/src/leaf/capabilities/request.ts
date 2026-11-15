import type {
  CapabilityResolutionContext,
  CapabilityResolver,
  LeafCapabilityHubPort,
} from './catalog';
import { createCapabilityHub, resolveRegisteredCapability } from './catalog';
import { FoundationError } from '../foundation/types';

export interface RequestCapabilityScope {
  readonly resolvers: Map<string, CapabilityResolver>;
  readonly hub: LeafCapabilityHubPort;
  outbound(
    capabilityId: string,
  ): (groupId: string, context?: CapabilityResolutionContext) => Promise<void>;
}

export interface CapabilityRequestLocals {
  leafCapabilityResolvers?: unknown;
  leafCapabilityHubPort?: unknown;
  leafCapabilityScope?: RequestCapabilityScope;
}

/** Install one resolver map and Hub per authenticated request. */
export function installRequestCapabilityScope(
  locals: CapabilityRequestLocals,
  validateGroup: (groupId: string) => void,
): RequestCapabilityScope {
  if (
    locals.leafCapabilityScope !== undefined ||
    locals.leafCapabilityResolvers !== undefined ||
    locals.leafCapabilityHubPort !== undefined
  )
    throw new FoundationError('CAPABILITY_HUB_ALREADY_INSTALLED');

  const resolvers = new Map<string, CapabilityResolver>();
  const hub = createCapabilityHub(resolvers, validateGroup);
  const scope: RequestCapabilityScope = Object.freeze({
    resolvers,
    hub,
    outbound: (capabilityId: string) => {
      if (!capabilityId.trim() || capabilityId !== capabilityId.trim())
        throw new FoundationError('CAPABILITY_HUB_REGISTRATION_INVALID');
      return async (groupId: string, context?: CapabilityResolutionContext) => {
        if (requireRequestCapabilityScope(locals) !== scope)
          throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
        validateGroup(groupId);
        const resolver = resolvers.get(capabilityId);
        if (!resolver) throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
        const descriptor = await resolveRegisteredCapability(
          resolvers,
          groupId,
          capabilityId,
          context,
        );
        if (
          descriptor.id !== capabilityId ||
          requireRequestCapabilityScope(locals) !== scope ||
          resolvers.get(capabilityId) !== resolver
        )
          throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
      };
    },
  });
  locals.leafCapabilityResolvers = resolvers;
  locals.leafCapabilityHubPort = hub;
  locals.leafCapabilityScope = scope;
  return scope;
}

/** A missing or replaced request scope never falls back to a sidecar resolver map. */
export function requireRequestCapabilityScope(
  locals: CapabilityRequestLocals,
): RequestCapabilityScope {
  const scope = locals.leafCapabilityScope;
  if (
    !scope ||
    !(scope.resolvers instanceof Map) ||
    typeof scope.hub !== 'function' ||
    typeof scope.outbound !== 'function' ||
    locals.leafCapabilityResolvers !== scope.resolvers ||
    locals.leafCapabilityHubPort !== scope.hub
  )
    throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  return scope;
}
