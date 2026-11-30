import type {
  CapabilityResolutionContext,
  CapabilityInvokePort,
  CapabilityResolver,
  LeafCapabilityHubPort,
  RequestCapabilityRegistration,
} from './catalog';
import { createCapabilityHub, resolveRegisteredCapability } from './catalog';
import { FoundationError } from '../foundation/types';

export interface RequestCapabilityScope {
  readonly resolvers: Map<string, CapabilityResolver>;
  readonly registrations: Map<string, RequestCapabilityRegistration>;
  readonly hub: LeafCapabilityHubPort;
  readonly invoke: CapabilityInvokePort;
  register(registration: RequestCapabilityRegistration): void;
  outbound(
    capabilityId: string,
  ): (groupId: string, context?: CapabilityResolutionContext) => Promise<void>;
}

export interface CapabilityRequestLocals {
  leafCapabilityResolvers?: unknown;
  leafCapabilityHubPort?: unknown;
  leafCapabilityRegistrations?: unknown;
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
    locals.leafCapabilityHubPort !== undefined ||
    locals.leafCapabilityRegistrations !== undefined
  )
    throw new FoundationError('CAPABILITY_HUB_ALREADY_INSTALLED');

  const resolvers = new Map<string, CapabilityResolver>();
  const registrations = new Map<string, RequestCapabilityRegistration>();
  const registeredHandlers = new Map<
    string,
    { registration: RequestCapabilityRegistration; resolver: CapabilityResolver }
  >();
  const hub = createCapabilityHub(resolvers, validateGroup);
  const register = (registration: RequestCapabilityRegistration): void => {
    if (
      registration == null ||
      typeof registration !== 'object' ||
      typeof registration.id !== 'string' ||
      !/^rc(?:\.[a-z0-9-]+){2,5}$/.test(registration.id) ||
      !Number.isSafeInteger(registration.revision) ||
      registration.revision < 1 ||
      typeof registration.source !== 'string' ||
      !registration.source.trim() ||
      typeof registration.authorization?.feature !== 'string' ||
      !registration.authorization.feature.trim() ||
      !Array.isArray(registration.authorization.permissions) ||
      registration.authorization.permissions.length === 0 ||
      !registration.authorization.permissions.every(
        (permission) => typeof permission === 'string' && permission.trim() !== '',
      ) ||
      typeof registration.schema?.parse !== 'function' ||
      registration.schema.jsonSchema == null ||
      typeof registration.schema.jsonSchema !== 'object' ||
      Array.isArray(registration.schema.jsonSchema) ||
      typeof registration.resolve !== 'function' ||
      typeof registration.invoke !== 'function' ||
      resolvers.has(registration.id) ||
      registrations.has(registration.id)
    ) {
      throw new FoundationError('CAPABILITY_HUB_REGISTRATION_INVALID');
    }
    const resolver: CapabilityResolver = async (groupId, context) => {
      const resolved = await registration.resolve({ groupId, authorization: context });
      return {
        ...resolved,
        id: registration.id,
        revision: registration.revision,
        source: registration.source,
        parameters: registration.schema.jsonSchema,
        authorization: {
          feature: registration.authorization.feature,
          permissions: [...registration.authorization.permissions],
        },
      };
    };
    registrations.set(registration.id, registration);
    resolvers.set(registration.id, resolver);
    registeredHandlers.set(registration.id, { registration, resolver });
  };
  const invoke: CapabilityInvokePort = async (groupId, capabilityId, revision, input, context) => {
    if (requireRequestCapabilityScope(locals) !== scope) {
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    }
    validateGroup(groupId);
    const registration = registrations.get(capabilityId);
    const resolver = resolvers.get(capabilityId);
    const registered = registeredHandlers.get(capabilityId);
    if (
      !registration ||
      !resolver ||
      !registered ||
      registered.registration !== registration ||
      registered.resolver !== resolver
    ) {
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    }
    const descriptor = await resolveRegisteredCapability(resolvers, groupId, capabilityId, context);
    if (descriptor.revision !== revision) {
      throw new FoundationError('CAPABILITY_REVISION_MISMATCH');
    }
    let parsed: unknown;
    try {
      parsed = registration.schema.parse(input);
    } catch {
      throw new FoundationError('CAPABILITY_ARGUMENTS_INVALID');
    }
    if (
      requireRequestCapabilityScope(locals) !== scope ||
      registrations.get(capabilityId) !== registration ||
      resolvers.get(capabilityId) !== resolver ||
      registeredHandlers.get(capabilityId) !== registered
    ) {
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    }
    return registration.invoke({ groupId }, parsed);
  };
  const scope: RequestCapabilityScope = Object.freeze({
    resolvers,
    registrations,
    hub,
    invoke,
    register,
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
  locals.leafCapabilityRegistrations = registrations;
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
    !(scope.registrations instanceof Map) ||
    typeof scope.hub !== 'function' ||
    typeof scope.invoke !== 'function' ||
    typeof scope.register !== 'function' ||
    typeof scope.outbound !== 'function' ||
    locals.leafCapabilityResolvers !== scope.resolvers ||
    locals.leafCapabilityHubPort !== scope.hub ||
    locals.leafCapabilityRegistrations !== scope.registrations
  )
    throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  return scope;
}
