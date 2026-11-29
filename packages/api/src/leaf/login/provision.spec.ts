import type { VerifiedIdentity } from '../foundation/types';
import type { NativeLeafUser } from './provision';
import { createLeafNativeUserProvisioner } from './provision';

const identity: VerifiedIdentity = {
  leafUserId: '61',
  email: 'verified@example.org',
  name: 'Verified User',
  memberships: [],
};
const tenantId = 'synthetic-tenant';
const nativeUser = (overrides: Partial<NativeLeafUser> = {}): NativeLeafUser => ({
  _id: { toString: () => 'native-user' },
  provider: 'leaf',
  idOnTheSource: identity.leafUserId,
  tenantId,
  ...overrides,
});

describe('LEAF native user provisioning', () => {
  it('marks only a newly created LEAF account as requiring first-login setup', async () => {
    const createNativeUser = jest.fn(async () => {});
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => null,
      createNativeUser,
      updateNativeUser: jest.fn(async () => {}),
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });

    await provision('new-leaf-user', identity);

    expect(createNativeUser).toHaveBeenCalledWith(
      'new-leaf-user',
      identity,
      tenantId,
      'required',
    );
    expect(invalidateNativeUser).toHaveBeenCalledWith('new-leaf-user');
  });

  it('leaves an existing pre-feature account without an explicit setup marker', async () => {
    const legacy = nativeUser();
    const createNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => legacy,
      createNativeUser,
      updateNativeUser: jest.fn(async () => {}),
      invalidateNativeUser: jest.fn(async () => {}),
      reportFailure: jest.fn(),
    });

    await provision('native-user', identity);

    expect(createNativeUser).not.toHaveBeenCalled();
    expect(legacy.leafWorkspaceSetupStatus).toBeUndefined();
  });

  it('does not block provisioning of an existing verified user while profile refresh fails', async () => {
    let rejectUpdate!: (error: Error) => void;
    const pendingUpdate = new Promise<void>((_resolve, reject) => {
      rejectUpdate = reject;
    });
    let reportFailure!: () => void;
    const refreshReported = new Promise<void>((resolve) => {
      reportFailure = resolve;
    });
    const findNativeUser = jest.fn(async () => nativeUser());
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
      findNativeUser: async () => nativeUser(),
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
      findNativeUser: async () => nativeUser(),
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
      findNativeUser: async () => nativeUser(),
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
    ['a non-LEAF provider', nativeUser({ provider: 'local' })],
    ['a different LEAF source ID', nativeUser({ idOnTheSource: '62' })],
    ['a different native ID', nativeUser({ _id: { toString: () => 'other-user' } })],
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

  it('retains a truly absent legacy namespace through concurrent re-login and profile refresh', async () => {
    const legacy = nativeUser();
    delete legacy.tenantId;
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => legacy,
      createNativeUser: jest.fn(async () => {}),
      updateNativeUser,
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });
    await Promise.all([provision('native-user', identity), provision('native-user', identity)]);
    expect(legacy).not.toHaveProperty('tenantId');
    expect(updateNativeUser).toHaveBeenCalled();
  });

  it('preserves an absent namespace when a concurrent create discovers an existing legacy user', async () => {
    const legacy = nativeUser();
    delete legacy.tenantId;
    const findNativeUser = jest.fn().mockResolvedValueOnce(null).mockResolvedValue(legacy);
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser,
      createNativeUser: async () => {
        throw new Error('DUPLICATE_CREATE');
      },
      updateNativeUser,
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });
    await expect(provision('native-user', identity)).resolves.toBeUndefined();
    expect(legacy).not.toHaveProperty('tenantId');
    expect(updateNativeUser).toHaveBeenCalledWith('native-user', identity);
  });

  it('binds a verified tenantless legacy account before refreshing its profile', async () => {
    const legacy = nativeUser();
    delete legacy.tenantId;
    const bindNativeUserTenant = jest.fn(async () => {});
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => legacy,
      createNativeUser: async () => {},
      updateNativeUser: async () => {},
      bindNativeUserTenant,
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).resolves.toBeUndefined();

    expect(bindNativeUserTenant).toHaveBeenCalledWith('native-user', identity, tenantId);
    expect(invalidateNativeUser).toHaveBeenCalled();
  });

  it.each([null, '', undefined])(
    'rejects an explicitly present invalid namespace (%s)',
    async (value) => {
      const updateNativeUser = jest.fn(async () => {});
      const provision = createLeafNativeUserProvisioner({
        tenantId,
        findNativeUser: async () => nativeUser({ tenantId: value } as Partial<NativeLeafUser>),
        createNativeUser: async () => {},
        updateNativeUser,
        invalidateNativeUser: async () => {},
        reportFailure: jest.fn(),
      });
      await expect(provision('native-user', identity)).rejects.toMatchObject({
        code: 'NATIVE_TENANT_CONFLICT',
      });
      expect(updateNativeUser).not.toHaveBeenCalled();
    },
  );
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
    expect(createNativeUser).toHaveBeenCalledWith(
      'native-user',
      identity,
      tenantId,
      'required',
    );
    expect(invalidateNativeUser).toHaveBeenCalledWith('native-user');
  });

  it('rejects an existing LEAF user bound to another tenant before profile refresh', async () => {
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId,
      findNativeUser: async () => nativeUser({ tenantId: 'another-tenant' }),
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
