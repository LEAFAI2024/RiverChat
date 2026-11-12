import type { CapabilityResolutionContext, CapabilityResolver } from './catalog';
import { resolveRegisteredCapability } from './catalog';
import { FoundationError } from '../foundation/types';

/** Register into the same request-owned map used by Capability Hub discovery. */
export function registerOutboundCapability(
  resolvers: Map<string, CapabilityResolver>,
  capabilityId: string,
  resolver: CapabilityResolver,
): void {
  if (!capabilityId.trim() || capabilityId !== capabilityId.trim() || resolvers.has(capabilityId)) {
    throw new FoundationError('CAPABILITY_HUB_REGISTRATION_INVALID');
  }
  resolvers.set(capabilityId, resolver);
}

/**
 * The resolver is request-bound and must verify current principal, session, group, feature
 * enablement and send entitlement. Its successful result must not be cached across calls.
 * This is a preflight; channel owners must recheck at their atomic dispatch boundary.
 */
export function createOutboundCapabilityCheck(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  validateGroup: (groupId: string) => void,
  capabilityId: string,
): (groupId: string, context?: CapabilityResolutionContext) => Promise<void> {
  if (!capabilityId.trim() || capabilityId !== capabilityId.trim()) {
    throw new FoundationError('CAPABILITY_HUB_REGISTRATION_INVALID');
  }
  return async (groupId: string, context?: CapabilityResolutionContext) => {
    validateGroup(groupId);
    const descriptor = await resolveRegisteredCapability(resolvers, groupId, capabilityId, context);
    if (descriptor.id !== capabilityId) throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  };
}

/** Resolve only a real reference using the channel's current-viewer authorization. */
export async function resolveOutboundLink<Context>(input: {
  context: Context;
  kind: 'draft' | 'sent' | 'uncertain';
  reference?: string;
  resolve: (
    context: Context,
    kind: 'draft' | 'sent' | 'uncertain',
    reference: string,
  ) => Promise<string | null>;
  diagnostic: (code: 'OUTBOUND_LINK_LOOKUP_FAILED') => void;
}): Promise<string | undefined> {
  if (!input.reference) return undefined;
  try {
    return (await input.resolve(input.context, input.kind, input.reference)) || undefined;
  } catch {
    try {
      input.diagnostic('OUTBOUND_LINK_LOOKUP_FAILED');
    } catch {
      // Preserve the original delivery outcome even if diagnostics fail.
    }
    return undefined;
  }
}
