import type { NativeScopeLookup } from '../foundation/nativeScope';
import type { LeafNativeNamespaceAuthority, LeafNativeNamespacePrincipal } from './namespace';
import { FoundationError } from '../foundation/types';

export type NativeScopeRolloutMode = 'strict' | 'registered-first';

export function parseNativeScopeRolloutMode(value?: string): NativeScopeRolloutMode {
  if (value === undefined || value === 'strict') return 'strict';
  if (value === 'registered-first') return value;
  throw new FoundationError('NATIVE_SCOPE_ROLLOUT_INVALID');
}

/** Existing registration is authoritative; only genuine absence may use the bounded transition. */
export function createLeafNativeScopeResolver(options: {
  mode: NativeScopeRolloutMode;
  lookup: (principal: LeafNativeNamespacePrincipal) => Promise<NativeScopeLookup>;
  legacy?: LeafNativeNamespaceAuthority;
  baseOnlyLegacy?: LeafNativeNamespaceAuthority;
  legacySource?: 'base-only';
}): LeafNativeNamespaceAuthority {
  if (options.legacySource !== undefined && options.legacySource !== 'base-only')
    throw new FoundationError('NATIVE_SCOPE_ROLLOUT_INVALID');
  const legacyAuthority =
    options.legacySource === 'base-only' ? options.baseOnlyLegacy : options.legacy;
  if (options.mode === 'registered-first' && !legacyAuthority)
    throw new FoundationError('NATIVE_SCOPE_ROLLOUT_INVALID');
  return {
    async resolve(principal) {
      const result = await options.lookup(principal);
      if (result.state === 'registered') return result.scope;
      if (result.state !== 'unregistered' || options.mode !== 'registered-first')
        throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
      const legacy = await legacyAuthority!.resolve(principal);
      // Recheck after filesystem/config I/O: a concurrent import must supersede legacy scope.
      const current = await options.lookup(principal);
      if (current.state === 'registered') return current.scope;
      if (current.state !== 'unregistered') throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
      if (legacy) return legacy;
      // The prior reader inherited this exact loaded identity tenant on an unlisted named user.
      if (
        typeof principal.tenantId !== 'string' ||
        !principal.tenantId.trim() ||
        principal.tenantId.trim() !== principal.tenantId ||
        principal.tenantId.includes('\0')
      )
        throw new FoundationError('NATIVE_SCOPE_INVALID_PRINCIPAL');
      return Object.freeze({ kind: 'tenant', tenantId: principal.tenantId });
    },
  };
}
