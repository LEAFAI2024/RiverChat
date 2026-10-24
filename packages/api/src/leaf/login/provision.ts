import type { VerifiedIdentity } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export interface NativeLeafUser {
  _id: { toString: () => string };
  provider: string;
  idOnTheSource?: string;
  role?: string;
  tenantId?: string;
}

interface NativeUserProvisioningOptions {
  tenantId: string;
  findNativeUser: (id: string) => Promise<NativeLeafUser | null>;
  createNativeUser: (id: string, identity: VerifiedIdentity, tenantId: string) => Promise<void>;
  claimNativeUserTenant?: (
    id: string,
    identity: VerifiedIdentity,
    tenantId: string,
  ) => Promise<
    | { ok: true; value: 'claimed' | 'already_claimed' }
    | { ok: false; error: { code: 'user_not_found' | 'identity_mismatch' | 'tenant_conflict' } }
  >;
  updateNativeUser: (id: string, identity: VerifiedIdentity) => Promise<void>;
  invalidateNativeUser: (id: string) => Promise<void>;
  reportFailure: (code: string) => void;
}

function reportRefreshFailure(reportFailure: NativeUserProvisioningOptions['reportFailure']): void {
  try {
    reportFailure('NATIVE_USER_REFRESH_FAILED');
  } catch (error) {
    try {
      console.error(
        '[leaf-integration-diagnostic]',
        JSON.stringify({ kind: error instanceof Error ? error.name : typeof error }),
      );
    } catch {
      // A failed diagnostic sink must not turn an already issued login into a rejection.
    }
  }
}

export function createLeafNativeUserProvisioner(options: NativeUserProvisioningOptions) {
  if (!options.tenantId.trim()) throw new Error('LEAF_TENANT_ID_REQUIRED');
  const provisioningTails = new Map<string, Promise<void>>();
  const refreshTails = new Map<string, Promise<void>>();

  const refreshWithoutBlockingLogin = (id: string, identity: VerifiedIdentity): void => {
    const previousRefresh = refreshTails.get(id) ?? Promise.resolve();
    const refresh = previousRefresh.then(async () => {
      let failed = false;
      try {
        await options.updateNativeUser(id, identity);
      } catch {
        failed = true;
      }
      try {
        await options.invalidateNativeUser(id);
      } catch {
        failed = true;
      }
      if (failed) reportRefreshFailure(options.reportFailure);
    });
    refreshTails.set(id, refresh);
    void refresh.then(() => {
      if (refreshTails.get(id) === refresh) refreshTails.delete(id);
    });
  };

  const verifyIdentity = (user: NativeLeafUser, identity: VerifiedIdentity): void => {
    if (user.provider !== 'leaf' || user.idOnTheSource !== identity.leafUserId) {
      throw new FoundationError('NATIVE_IDENTITY_CONFLICT');
    }
    if (user.tenantId != null && user.tenantId !== '' && user.tenantId !== options.tenantId) {
      throw new FoundationError('NATIVE_TENANT_CONFLICT');
    }
  };

  return async (id: string, identity: VerifiedIdentity): Promise<void> => {
    const previousProvisioning = provisioningTails.get(id) ?? Promise.resolve();
    let releaseProvisioning!: () => void;
    const provisioningGate = new Promise<void>((resolve) => {
      releaseProvisioning = resolve;
    });
    const provisioning = previousProvisioning.then(() => provisioningGate);
    provisioningTails.set(id, provisioning);

    try {
      await previousProvisioning;

      const existing = await options.findNativeUser(id);
      if (existing) {
        verifyIdentity(existing, identity);
        if (existing.tenantId == null || existing.tenantId === '') {
          const claim = await options.claimNativeUserTenant?.(id, identity, options.tenantId);
          if (!claim) throw new FoundationError('NATIVE_TENANT_CLAIM_UNAVAILABLE');
          if (!claim.ok) {
            const code =
              claim.error.code === 'tenant_conflict'
                ? 'NATIVE_TENANT_CONFLICT'
                : claim.error.code === 'identity_mismatch'
                  ? 'NATIVE_IDENTITY_CONFLICT'
                  : 'NATIVE_USER_NOT_FOUND';
            throw new FoundationError(code);
          }
          return;
        }
        refreshWithoutBlockingLogin(id, identity);
        return;
      }

      try {
        await options.createNativeUser(id, identity, options.tenantId);
      } catch (error) {
        const concurrent = await options.findNativeUser(id);
        if (!concurrent) throw error;
        verifyIdentity(concurrent, identity);
        if (concurrent.tenantId == null || concurrent.tenantId === '') {
          const claim = await options.claimNativeUserTenant?.(id, identity, options.tenantId);
          if (!claim) throw new FoundationError('NATIVE_TENANT_CLAIM_UNAVAILABLE');
          if (!claim.ok) {
            const code =
              claim.error.code === 'tenant_conflict'
                ? 'NATIVE_TENANT_CONFLICT'
                : claim.error.code === 'identity_mismatch'
                  ? 'NATIVE_IDENTITY_CONFLICT'
                  : 'NATIVE_USER_NOT_FOUND';
            throw new FoundationError(code);
          }
          return;
        }
        refreshWithoutBlockingLogin(id, identity);
        return;
      }
      await options.invalidateNativeUser(id);
    } finally {
      releaseProvisioning();
      if (provisioningTails.get(id) === provisioning) provisioningTails.delete(id);
    }
  };
}
