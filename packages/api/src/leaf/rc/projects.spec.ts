import type { LeafFoundation } from '../foundation/service';
import { FoundationError } from '../foundation/types';
import { verifyRcProjects } from './projects';

describe('RC project verification', () => {
  const actor = { tenantId: 't', riverUserId: 'b', leafUserId: 'leaf-b', sessionId: 'session' };
  it('checks B current group access instead of A credentials', async () => {
    const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
    const foundation = { verifyUserGroupAccess } as unknown as Pick<
      LeafFoundation,
      'verifyUserGroupAccess'
    >;
    expect(await verifyRcProjects(foundation, actor, ['site'])).toEqual(['site']);
    expect(verifyUserGroupAccess).toHaveBeenCalledWith(
      { tenantId: 't', userId: 'b', leafUserId: 'leaf-b' },
      'site',
    );
  });
  it('rejects an absent or invalid session LEAF identity before checking any group', async () => {
    const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
    const foundation = { verifyUserGroupAccess } as unknown as Pick<
      LeafFoundation,
      'verifyUserGroupAccess'
    >;
    for (const leafUserId of [undefined, null, '']) {
      await expect(
        verifyRcProjects(foundation, { ...actor, leafUserId } as typeof actor, ['site']),
      ).rejects.toThrow('INVALID_ID');
    }
    expect(verifyUserGroupAccess).not.toHaveBeenCalled();
  });
  it('excludes denied projects but fails closed if group access cannot be checked', async () => {
    const verifyUserGroupAccess = jest
      .fn()
      .mockRejectedValueOnce(new FoundationError('ACCESS_NO_GROUP_ACCESS'))
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('offline'));
    const foundation = { verifyUserGroupAccess } as unknown as Pick<
      LeafFoundation,
      'verifyUserGroupAccess'
    >;
    await expect(verifyRcProjects(foundation, actor, ['denied-site', 'allowed-site'])).resolves.toEqual([
      'allowed-site',
    ]);
    await expect(verifyRcProjects(foundation, actor, ['site'])).rejects.toThrow('offline');
  });
  it('limits concurrent site checks to three', async () => {
    let active = 0;
    let maximum = 0;
    const verifyUserGroupAccess = jest.fn(async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active -= 1;
      return true;
    });
    const foundation = { verifyUserGroupAccess } as unknown as Pick<
      LeafFoundation,
      'verifyUserGroupAccess'
    >;
    await verifyRcProjects(foundation, actor, ['one', 'two', 'three', 'four']);
    expect(maximum).toBe(3);
    expect(verifyUserGroupAccess).toHaveBeenCalledTimes(4);
  });
  it('continues checking later batches after a denied site', async () => {
    const verifyUserGroupAccess = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const foundation = { verifyUserGroupAccess } as unknown as Pick<
      LeafFoundation,
      'verifyUserGroupAccess'
    >;
    await expect(verifyRcProjects(foundation, actor, ['one', 'two', 'three', 'four'])).resolves.toEqual([
      'two',
      'three',
      'four',
    ]);
    expect(verifyUserGroupAccess).toHaveBeenCalledTimes(4);
  });
});
