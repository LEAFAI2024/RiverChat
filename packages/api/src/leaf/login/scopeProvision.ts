import type { LeafNativeScopeStore } from '../foundation/nativeScope';
import type { VerifiedIdentity } from '../foundation/types';
import type { NativeLeafUser } from './provision';
import type { NativeScopeRolloutMode } from './scopeResolution';
import { FoundationError } from '../foundation/types';

/** Keep the production provision adapter independently testable with the real scope store. */
export function createLeafScopeProvisioning(
  store: Pick<
    LeafNativeScopeStore,
    | 'resolveRegisteredNamespace'
    | 'registerVerifiedLoginScope'
    | 'assertRegisteredLoginScope'
    | 'lookupRegisteredNamespace'
  >,
  tenants: { businessTenantId: string; identityTenantId: string },
  mode: NativeScopeRolloutMode = 'strict',
): (
  user: NativeLeafUser,
  identity: VerifiedIdentity,
  registration: 'newly-provisioned' | 'existing',
) => Promise<void> {
  return async (user, identity, registration) => {
    const { businessTenantId, identityTenantId } = tenants;
    if (!user.createdAt || user.provider !== 'leaf' || !user.idOnTheSource)
      throw new FoundationError('NATIVE_SCOPE_INVALID_PRINCIPAL');
    if (registration === 'newly-provisioned' && user.tenantId !== identityTenantId)
      throw new FoundationError('NATIVE_SCOPE_IDENTITY_MISMATCH');
    const principal = {
      nativeUserId: user._id.toString(),
      provider: 'leaf' as const,
      idOnTheSource: user.idOnTheSource,
      createdAt: user.createdAt,
      ...(Object.prototype.hasOwnProperty.call(user, 'tenantId')
        ? { tenantId: user.tenantId }
        : {}),
    };
    if (mode === 'registered-first' && registration === 'existing') {
      const result = await store.lookupRegisteredNamespace({ businessTenantId, ...principal });
      if (result.state === 'registered' || result.state === 'unregistered') return;
      // An existing row with incomplete identity joins must not become legacy fallback.
    }
    const registered = await store.resolveRegisteredNamespace({ businessTenantId, ...principal });
    if (registered) return;
    const verifiedScopeIdentity = {
      identityTenantId,
      riverUserId: principal.nativeUserId,
      leafUserId: identity.leafUserId,
    };
    if (registration === 'existing') {
      if (user.tenantId !== identityTenantId)
        throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
      // Only persisted newly-provisioned provenance can attest an interrupted first login.
      // This assertion neither returns a data scope nor creates/updates its registration.
      await store.assertRegisteredLoginScope({
        businessTenantId,
        identity: verifiedScopeIdentity,
        principal,
      });
      return;
    }
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: verifiedScopeIdentity,
      principal,
      registration,
    });
  };
}
