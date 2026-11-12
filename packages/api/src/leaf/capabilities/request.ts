import type {
  CapabilityResolutionContext,
  CapabilityResolver,
  LeafCapabilityHubPort,
} from './catalog';
import { createOutboundCapabilityCheck } from './outbound';
import { FoundationError } from '../foundation/types';
import { createCapabilityHub } from './catalog';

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

/** The authenticated request owner installs once only when Hub is enabled for that request. */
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
  const resolveHub = createCapabilityHub(resolvers, validateGroup);
  const hub: LeafCapabilityHubPort = async (groupId, capabilityId) => {
    if (requireRequestCapabilityScope(locals) !== scope)
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    const result = await resolveHub(groupId, capabilityId);
    if (requireRequestCapabilityScope(locals) !== scope)
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    return result;
  };
  const scope: RequestCapabilityScope = Object.freeze({
    resolvers,
    hub,
    outbound: (capabilityId: string) => {
      const check = createOutboundCapabilityCheck(resolvers, validateGroup, capabilityId);
      return async (groupId: string, context?: CapabilityResolutionContext) => {
        if (requireRequestCapabilityScope(locals) !== scope)
          throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
        const resolver = resolvers.get(capabilityId);
        await check(groupId, context);
        if (
          requireRequestCapabilityScope(locals) !== scope ||
          !resolver ||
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

/** No implicit fallback or creation; legacy, missing and mismatched wiring fail closed. */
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
