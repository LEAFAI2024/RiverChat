import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { NativeDataScope, UserErasurePrincipal } from '@librechat/data-schemas';
import type { LeafNativeNamespaceAuthority } from '../leaf/login/namespace';

export interface UserErasureAuthorityDependencies {
  readPrincipal: (id: string) => Promise<UserErasurePrincipal | null>;
  namespaceAuthority: LeafNativeNamespaceAuthority;
}

/** Resolve the persisted deletion subject; never inherit the administrator's content scope. */
export function createUserErasureScopeResolver(
  deps: UserErasureAuthorityDependencies,
): (id: string, expectedIdentityTenantId?: string) => Promise<NativeDataScope> {
  return async (id, expectedIdentityTenantId) => {
    const principal = await deps.readPrincipal(id);
    if (!principal || principal.id !== id) throw new Error('USER_ERASURE_PRINCIPAL_UNVERIFIED');
    if (principal.tenantId !== expectedIdentityTenantId)
      throw new Error('USER_ERASURE_IDENTITY_CHANGED');
    const override = await deps.namespaceAuthority.resolve({
      nativeUserId: principal.id,
      provider: principal.provider,
      createdAt: principal.createdAt,
      ...(principal.tenantId !== undefined && { tenantId: principal.tenantId }),
      ...(principal.idOnTheSource !== undefined && { idOnTheSource: principal.idOnTheSource }),
    });
    // Undefined is the authority's explicit "inherit persisted identity namespace" contract.
    const scope =
      override ??
      (principal.tenantId === undefined
        ? { kind: 'absent' as const }
        : { kind: 'tenant' as const, tenantId: principal.tenantId });
    if (
      !scope ||
      (scope.kind !== 'absent' && scope.kind !== 'tenant') ||
      (scope.kind === 'absent' && Object.prototype.hasOwnProperty.call(scope, 'tenantId')) ||
      (scope.kind === 'tenant' &&
        (typeof scope.tenantId !== 'string' ||
          !scope.tenantId.trim() ||
          scope.tenantId.trim() !== scope.tenantId ||
          scope.tenantId === SYSTEM_TENANT_ID))
    ) {
      throw new Error('USER_ERASURE_NATIVE_AUTHORITY_INVALID');
    }
    return Object.freeze(
      scope.kind === 'absent' ? { kind: 'absent' } : { kind: 'tenant', tenantId: scope.tenantId },
    );
  };
}
