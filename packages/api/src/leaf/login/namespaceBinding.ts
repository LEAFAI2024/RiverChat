import type { LeafNativeNamespaceAuthority, LeafNativeNamespacePrincipal } from './namespace';

export interface LeafNamespaceResolverBinding {
  bind(resolve: LeafNativeNamespaceAuthority['resolve']): void;
  resolve(
    principal: LeafNativeNamespacePrincipal,
  ): ReturnType<LeafNativeNamespaceAuthority['resolve']>;
}

/** Create a composition-owned binding for the existing LEAF runtime resolver. */
export function createLeafNamespaceResolverBinding(): LeafNamespaceResolverBinding {
  let resolver: LeafNativeNamespaceAuthority['resolve'] | undefined;
  return {
    bind(resolve) {
      resolver = resolve;
    },
    async resolve(principal) {
      if (!resolver) throw new Error('NATIVE_SCOPE_RESOLVER_UNAVAILABLE');
      return resolver(principal);
    },
  };
}
