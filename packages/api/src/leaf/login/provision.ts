import type { SqlConnection, VerifiedIdentity } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export interface NativeLeafUser {
  _id: { toString: () => string };
  provider: string;
  idOnTheSource?: string;
  role?: string;
  tenantId?: string;
  name?: string;
  email?: string;
  avatar?: string;
  createdAt?: Date | string;
  leafWorkspaceSetupStatus?: 'required' | 'complete';
}

interface NativeUserProvisioningOptions {
  tenantId: string;
  findNativeUser: (id: string) => Promise<NativeLeafUser | null>;
  createNativeUser: (
    id: string,
    identity: VerifiedIdentity,
    tenantId: string,
    workspaceSetupStatus: 'required',
  ) => Promise<void>;
  updateNativeUser: (id: string, identity: VerifiedIdentity) => Promise<void>;
  bindNativeUserTenant?: (
    id: string,
    identity: VerifiedIdentity,
    tenantId: string,
  ) => Promise<void>;
  registerNativeNamespace?: (
    user: NativeLeafUser,
    identity: VerifiedIdentity,
    registration: 'newly-provisioned' | 'existing',
    client?: SqlConnection,
  ) => Promise<void>;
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

  const verifyIdentity = (id: string, user: NativeLeafUser, identity: VerifiedIdentity): void => {
    if (
      !user._id ||
      user._id.toString() !== id ||
      user.provider !== 'leaf' ||
      user.idOnTheSource !== identity.leafUserId
    ) {
      throw new FoundationError('NATIVE_IDENTITY_CONFLICT');
    }
    if (
      Object.prototype.hasOwnProperty.call(user, 'tenantId') &&
      user.tenantId !== options.tenantId
    ) {
      throw new FoundationError('NATIVE_TENANT_CONFLICT');
    }
  };

  const refreshExistingUser = async (
    id: string,
    user: NativeLeafUser,
    identity: VerifiedIdentity,
    client?: SqlConnection,
  ): Promise<void> => {
    verifyIdentity(id, user, identity);
    // Register the verified namespace before filling a missing native identity tenant.
    if (client) await options.registerNativeNamespace?.(user, identity, 'existing', client);
    else await options.registerNativeNamespace?.(user, identity, 'existing');
    if (user.tenantId === undefined && options.bindNativeUserTenant) {
      await options.bindNativeUserTenant(id, identity, options.tenantId);
      await options.invalidateNativeUser(id);
      refreshWithoutBlockingLogin(id, identity);
      return;
    }
    refreshWithoutBlockingLogin(id, identity);
  };

  return async (id: string, identity: VerifiedIdentity, client?: SqlConnection): Promise<void> => {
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
        await refreshExistingUser(id, existing, identity, client);
        return;
      }

      try {
        await options.createNativeUser(id, identity, options.tenantId, 'required');
      } catch (error) {
        const concurrent = await options.findNativeUser(id);
        if (!concurrent) throw error;
        await refreshExistingUser(id, concurrent, identity, client);
        return;
      }
      if (options.registerNativeNamespace) {
        const created = await options.findNativeUser(id);
        if (!created) throw new FoundationError('NATIVE_USER_NOT_FOUND');
        verifyIdentity(id, created, identity);
        if (client) await options.registerNativeNamespace(created, identity, 'newly-provisioned', client);
        else await options.registerNativeNamespace(created, identity, 'newly-provisioned');
      }
      await options.invalidateNativeUser(id);
    } finally {
      releaseProvisioning();
      if (provisioningTails.get(id) === provisioning) provisioningTails.delete(id);
    }
  };
}
