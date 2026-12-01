import type { NativeScopeLookup } from '../foundation/nativeScope';
import type { LeafNativeNamespaceAuthority, LeafNativeNamespacePrincipal } from './namespace';
import { FoundationError } from '../foundation/types';

/** Reject obsolete transition configuration rather than silently re-enable another authority. */
export function assertDbNativeScopeMode(value?: string): void {
  if (value !== undefined && value !== 'strict')
    throw new FoundationError('NATIVE_SCOPE_ROLLOUT_INVALID');
}

/** LEAF content scope comes exclusively from the registered DB mapping. */
export function createLeafNativeScopeResolver(options: {
  lookup: (principal: LeafNativeNamespacePrincipal) => Promise<NativeScopeLookup>;
}): LeafNativeNamespaceAuthority {
  return {
    async resolve(principal) {
      const result = await options.lookup(principal);
      if (result.state === 'registered') return result.scope;
      throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
    },
  };
}
