import type { VerifiedIdentity } from '../foundation/types';
import { createLeafNativeUserProvisioner } from './provision';

const identity: VerifiedIdentity = {
  leafUserId: '61',
  email: 'verified@example.org',
  name: 'Verified User',
  memberships: [],
};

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
    const findNativeUser = jest.fn(async () => ({ provider: 'leaf', idOnTheSource: '61' }));
    const createNativeUser = jest.fn(async () => {});
    const updateNativeUser = jest.fn(() => pendingUpdate);
    const invalidateNativeUser = jest.fn(async () => {});
    const report = jest.fn((_code: string) => reportFailure());
    const provision = createLeafNativeUserProvisioner({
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
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: '61' }),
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
      findNativeUser: async () => ({ provider: 'leaf', idOnTheSource: '61' }),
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

  it('still rejects a conflicting native account before refreshing profile data', async () => {
    const updateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      findNativeUser: async () => ({ provider: 'local', idOnTheSource: '61' }),
      createNativeUser: async () => {},
      updateNativeUser,
      invalidateNativeUser: async () => {},
      reportFailure: jest.fn(),
    });

    await expect(provision('native-user', identity)).rejects.toMatchObject({
      code: 'NATIVE_IDENTITY_CONFLICT',
    });
    expect(updateNativeUser).not.toHaveBeenCalled();
  });

  it('requires new native account creation before login can proceed', async () => {
    const createNativeUser = jest.fn(async () => {
      throw new Error('native account creation failed');
    });
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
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
});
