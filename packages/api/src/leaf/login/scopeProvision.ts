import type { LeafNativeScopeStore } from '../foundation/nativeScope';
import type { SqlConnection, VerifiedIdentity } from '../foundation/types';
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
  client?: SqlConnection,
) => Promise<void> {
  return async (user, identity, registration, client) => {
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
    if (registration === 'existing') {
      if (Object.prototype.hasOwnProperty.call(user, 'tenantId') && user.tenantId !== identityTenantId)
        throw new FoundationError('NATIVE_SCOPE_IDENTITY_MISMATCH');
      const lookup = { businessTenantId, ...principal };
      const result = client
        ? await store.lookupRegisteredNamespace(lookup, client)
        : await store.lookupRegisteredNamespace(lookup);
      if (result.state === 'registered') return;
      if (result.state === 'unregistered' && mode === 'registered-first') return;
      const verifiedScopeIdentity = {
        identityTenantId,
        riverUserId: principal.nativeUserId,
        leafUserId: identity.leafUserId,
      };
      if (result.state === 'pending-identity') {
        // Retry only after the store verifies exact persisted login provenance.
        const retry = {
          businessTenantId,
          identity: verifiedScopeIdentity,
          principal,
        };
        if (client) await store.assertRegisteredLoginScope(retry, client);
        else await store.assertRegisteredLoginScope(retry);
        return;
      }
      const input = {
        businessTenantId,
        identity: verifiedScopeIdentity,
        principal,
        registration: 'existing-named' as const,
      };
      if (client) await store.registerVerifiedLoginScope(input, client);
      else await store.registerVerifiedLoginScope(input);
      return;
    }
    const lookup = { businessTenantId, ...principal };
    const registered = client
      ? await store.resolveRegisteredNamespace(lookup, client)
      : await store.resolveRegisteredNamespace(lookup);
    if (registered) return;
    const input = {
      businessTenantId,
      identity: {
        identityTenantId,
        riverUserId: principal.nativeUserId,
        leafUserId: identity.leafUserId,
      },
      principal,
      registration,
    };
    if (client) await store.registerVerifiedLoginScope(input, client);
    else await store.registerVerifiedLoginScope(input);
  };
}
