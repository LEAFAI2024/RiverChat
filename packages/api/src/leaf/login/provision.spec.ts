import type { VerifiedIdentity } from '../foundation/types';
import { createLeafNativeUserProvisioner } from './provision';

const identity: VerifiedIdentity = {
  leafUserId: '61',
  email: 'verified@example.org',
  name: 'Verified User',
  memberships: [],
};
const tenantId = 'synthetic-tenant';

describe('LEAF native user provisioning', () => {
  it('does not block provisioning of an existing verified user while profile refresh fails', async () => {
    let rejectUpdate!: (error: Error) => void;
    const pendingUpdate = new Promise<void>((_resolve, reject) => {
      rejectUpdate = reject;
    });
    let reportFailure!: () => void;
    const refreshReported = new Promise<void>((resolve) => {
      reportFailure = resolve;
    });
    const findNativeUser = jest.fn(async () => ({ provider: 'leaf', idOnTheSource: '61', tenantId }));
    const createNativeUser = jest.fn(async () => {});
    const updateNativeUser = jest.fn(() => pendingUpdate);
    const invalidateNativeUser = jest.fn(async () => {});
    const report = jest.fn((_code: string) => reportFailure());
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser,
      createNativeUser,
      updateNativeUser,
      invalidateNativeUser,
      reportFailure: report,
    });

    await expect(provision('native-user', identity)).resolves.toBeUndefined();
    expect(updateNativeUser).toHaveBeenCalledWith('native-user', identity);
    expect(createNativeUser).not.toHaveBeenCalled();

    rejectUpdate(new Error('profile database unavailable'));
    await refreshReported;

    expect(invalidateNativeUser).toHaveBeenCalledWith('native-user');
    expect(report).toHaveBeenCalledWith('NATIVE_USER_REFRESH_FAILED');
  });

  it('keeps verified login available when refresh, cache invalidation, and failure reporting fail', async () => {
    let signalRefreshFailure!: () => void;
    const refreshFailureReported = new Promise<void>((resolve) => {
      signalRefreshFailure = resolve;
    });
    const updateNativeUser = jest.fn(async () => {
      throw new Error('profile database unavailable');
    });
    const invalidateNativeUser = jest.fn(async () => {
      throw new Error('auth cache unavailable');
    });
    const reportFailure = jest.fn(() => {
      signalRefreshFailure();
      throw new Error('telemetry unavailable');
    });
    const diagnostic = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: '61', tenantId }),
      createNativeUser: async () => {},
      updateNativeUser,
      invalidateNativeUser,
      reportFailure,
    });

    try {
      await expect(provision('native-user', identity)).resolves.toBeUndefined();
      await refreshFailureReported;

      expect(updateNativeUser).toHaveBeenCalledWith('native-user', identity);
      expect(invalidateNativeUser).toHaveBeenCalledWith('native-user');
      expect(reportFailure).toHaveBeenCalledWith('NATIVE_USER_REFRESH_FAILED');
      expect(diagnostic).toHaveBeenCalledWith(
        '[leaf-integration-diagnostic]',
        JSON.stringify({ kind: 'Error' }),
      );
    } finally {
      diagnostic.mockRestore();
    }
  });

  it('keeps overlapping profile refreshes ordered while both logins remain non-blocking', async () => {
    const olderIdentity: VerifiedIdentity = {
      ...identity,
      email: 'older@example.org',
      name: 'Older Verified User',
    };
    const newerIdentity: VerifiedIdentity = {
      ...identity,
      email: 'newer@example.org',
      name: 'Newer Verified User',
    };
    let resolveOlderUpdate!: () => void;
    const olderUpdate = new Promise<void>((resolve) => {
      resolveOlderUpdate = resolve;
    });
    let resolveOlderStarted!: () => void;
    const olderStarted = new Promise<void>((resolve) => {
      resolveOlderStarted = resolve;
    });
    let resolveRefreshesCompleted!: () => void;
    const refreshesCompleted = new Promise<void>((resolve) => {
      resolveRefreshesCompleted = resolve;
    });
    const appliedProfiles: string[] = [];
    let invalidationCount = 0;
    const updateNativeUser = jest.fn(async (_id: string, profile: VerifiedIdentity) => {
      if (profile.email === olderIdentity.email) {
        resolveOlderStarted();
        await olderUpdate;
      }
      appliedProfiles.push(profile.email);
    });
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: '61', tenantId }),
      createNativeUser: jest.fn(async () => {}),
      updateNativeUser,
      invalidateNativeUser: async () => {
        invalidationCount += 1;
        if (invalidationCount === 2) resolveRefreshesCompleted();
      },
      reportFailure: jest.fn(),
    });

    const olderLogin = provision('native-user', olderIdentity);
    await expect(olderLogin).resolves.toBeUndefined();
    await olderStarted;
    expect(appliedProfiles).toEqual([]);

    const newerLogin = provision('native-user', newerIdentity);
    await expect(Promise.all([olderLogin, newerLogin])).resolves.toEqual([undefined, undefined]);
    expect(appliedProfiles).toEqual([]);

    resolveOlderUpdate();
    await refreshesCompleted;

    expect(appliedProfiles).toEqual([olderIdentity.email, newerIdentity.email]);
    expect(updateNativeUser).toHaveBeenNthCalledWith(1, 'native-user', olderIdentity);
    expect(updateNativeUser).toHaveBeenNthCalledWith(2, 'native-user', newerIdentity);
    expect(invalidationCount).toBe(2);
  });

  it('continues the per-user refresh queue after an earlier refresh fails', async () => {
    const olderIdentity: VerifiedIdentity = {
      ...identity,
      email: 'older@example.org',
      name: 'Older Verified User',
    };
    const newerIdentity: VerifiedIdentity = {
      ...identity,
      email: 'newer@example.org',
      name: 'Newer Verified User',
    };
    let rejectOlderUpdate!: (error: Error) => void;
    const olderUpdate = new Promise<void>((_resolve, reject) => {
      rejectOlderUpdate = reject;
    });
    let resolveOlderStarted!: () => void;
    const olderStarted = new Promise<void>((resolve) => {
      resolveOlderStarted = resolve;
    });
    let resolveRefreshesCompleted!: () => void;
    const refreshesCompleted = new Promise<void>((resolve) => {
      resolveRefreshesCompleted = resolve;
    });
    const appliedProfiles: string[] = [];
    let invalidationCount = 0;
    const reportFailure = jest.fn();
    const updateNativeUser = jest.fn(async (_id: string, profile: VerifiedIdentity) => {
      if (profile.email === olderIdentity.email) {
        resolveOlderStarted();
        await olderUpdate;
      }
      appliedProfiles.push(profile.email);
    });
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: '61', tenantId }),
      createNativeUser: jest.fn(async () => {}),
      updateNativeUser,
      invalidateNativeUser: async () => {
        invalidationCount += 1;
        if (invalidationCount === 2) resolveRefreshesCompleted();
      },
      reportFailure,
    });

    const olderLogin = provision('native-user', olderIdentity);
    await expect(olderLogin).resolves.toBeUndefined();
    await olderStarted;
    const newerLogin = provision('native-user', newerIdentity);
    await expect(Promise.all([olderLogin, newerLogin])).resolves.toEqual([undefined, undefined]);

    rejectOlderUpdate(new Error('profile database unavailable'));
    await refreshesCompleted;

    expect(appliedProfiles).toEqual([newerIdentity.email]);
    expect(updateNativeUser).toHaveBeenNthCalledWith(2, 'native-user', newerIdentity);
    expect(invalidationCount).toBe(2);
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledWith('NATIVE_USER_REFRESH_FAILED');
  });

  it.each([
    ['a non-LEAF provider', { provider: 'local', idOnTheSource: '61' }],
    ['a different LEAF source ID', { provider: 'leaf', idOnTheSource: '62' }],
  ])('rejects %s before refreshing profile data', async (_case, nativeUser) => {
    const updateNativeUser = jest.fn(async () => {});
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => nativeUser,
      createNativeUser: async () => {},
      updateNativeUser,
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).rejects.toMatchObject({
      code: 'NATIVE_IDENTITY_CONFLICT',
    });
    expect(updateNativeUser).not.toHaveBeenCalled();
    expect(invalidateNativeUser).not.toHaveBeenCalled();
  });

  it('claims an exact legacy LEAF account for the verified tenant before returning', async () => {
    const claimNativeUserTenant = jest.fn(async () => ({ ok: true as const, value: 'claimed' as const }));
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: identity.leafUserId }),
      createNativeUser: async () => {},
      claimNativeUserTenant,
      updateNativeUser,
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).resolves.toBeUndefined();

    expect(claimNativeUserTenant).toHaveBeenCalledWith('native-user', identity, tenantId);
    expect(updateNativeUser).not.toHaveBeenCalled();
  });

  it('fails closed when the exact legacy account cannot be claimed', async () => {
    const claimNativeUserTenant = jest.fn(async () => ({
      ok: false as const,
      error: { code: 'tenant_conflict' as const },
    }));
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: identity.leafUserId }),
      createNativeUser: async () => {},
      claimNativeUserTenant,
      updateNativeUser: async () => {},
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).rejects.toMatchObject({
      code: 'NATIVE_TENANT_CONFLICT',
    });
  });

  it('requires new native account creation before login can proceed', async () => {
    const createNativeUser = jest.fn(async () => {
      throw new Error('native account creation failed');
    });
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => null,
      createNativeUser,
      updateNativeUser: async () => {},
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).rejects.toThrow(
      'native account creation failed',
    );
    expect(invalidateNativeUser).not.toHaveBeenCalled();
  });

  it('passes the trusted tenant to new native account creation', async () => {
    const createNativeUser = jest.fn(async () => {});
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => null,
      createNativeUser,
      updateNativeUser: async () => {},
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });

    await provision('native-user', identity);
    expect(createNativeUser).toHaveBeenCalledWith('native-user', identity, tenantId);
    expect(invalidateNativeUser).toHaveBeenCalledWith('native-user');
  });

  it('rejects an existing LEAF user bound to another tenant before profile refresh', async () => {
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => ({
        provider: 'leaf',
        idOnTheSource: identity.leafUserId,
        tenantId: 'another-tenant',
      }),
      createNativeUser: async () => {},
      updateNativeUser,
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).rejects.toMatchObject({
      code: 'NATIVE_TENANT_CONFLICT',
    });
    expect(updateNativeUser).not.toHaveBeenCalled();
  });
});
