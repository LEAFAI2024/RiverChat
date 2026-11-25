import type { ProjectRiverchatSetting } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import { createAvailableProjectLister } from './available-projects';

const context: AuthContext = {
  tenantId: 'tenant-1',
  riverUserId: 'river-user-1',
  leafUserId: 'leaf-user-1',
  sessionId: 'a'.repeat(64),
};

const setting = (groupId: string, enabled: boolean): ProjectRiverchatSetting => ({
  groupId,
  serviceKey: 'riverchat',
  enabled,
  updatedByUserId: 'admin-1',
  updatedAt: '2026-11-25T00:00:00.000Z',
});

describe('available RiverChat project list', () => {
  it('limits results to enabled projects with the exact session identity and live PMS access', async () => {
    const listRiverchatSettings = jest
      .fn()
      .mockResolvedValue([setting('enabled-and-allowed', true), setting('disabled', false)]);
    const listProjectNames = jest.fn().mockResolvedValue([
      { groupId: 'enabled-and-allowed', name: 'Hillcrest' },
      { groupId: 'disabled', name: 'Disabled project' },
    ]);
    const verifyDirectoryProjectAccess = jest.fn().mockResolvedValue(true);
    const list = createAvailableProjectLister({
      listRiverchatSettings,
      listProjectNames,
      verifyDirectoryProjectAccess,
    });

    await expect(list(context)).resolves.toEqual([
      { groupId: 'enabled-and-allowed', name: 'Hillcrest' },
    ]);
    expect(listRiverchatSettings).toHaveBeenCalledWith(context.tenantId);
    expect(listProjectNames).toHaveBeenCalledWith(context.tenantId);
    expect(verifyDirectoryProjectAccess).toHaveBeenCalledTimes(1);
    expect(verifyDirectoryProjectAccess).toHaveBeenCalledWith({
      tenantId: context.tenantId,
      riverUserId: context.riverUserId,
      leafUserId: context.leafUserId,
      groupId: 'enabled-and-allowed',
      requireIdentity: true,
    });
  });

  it('omits enabled projects whose live PMS access is denied', async () => {
    const verifyDirectoryProjectAccess = jest.fn().mockResolvedValue(false);
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest.fn().mockResolvedValue([setting('denied', true)]),
      listProjectNames: jest.fn().mockResolvedValue([{ groupId: 'denied', name: 'Denied' }]),
      verifyDirectoryProjectAccess,
    });

    await expect(list(context)).resolves.toEqual([]);
  });

  it('returns a normal empty result when no RiverChat project is enabled', async () => {
    const listProjectNames = jest.fn();
    const verifyDirectoryProjectAccess = jest.fn();
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest.fn().mockResolvedValue([setting('disabled', false)]),
      listProjectNames,
      verifyDirectoryProjectAccess,
    });

    await expect(list(context)).resolves.toEqual([]);
    expect(listProjectNames).not.toHaveBeenCalled();
    expect(verifyDirectoryProjectAccess).not.toHaveBeenCalled();
  });

  it('uses groupId as a display fallback when a project name has not been observed', async () => {
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest.fn().mockResolvedValue([setting('unobserved-project', true)]),
      listProjectNames: jest.fn().mockResolvedValue([]),
      verifyDirectoryProjectAccess: jest.fn().mockResolvedValue(true),
    });

    await expect(list(context)).resolves.toEqual([
      { groupId: 'unobserved-project', name: 'unobserved-project' },
    ]);
  });

  it('fails closed without returning a partial roster when a live access check is unavailable', async () => {
    const verifyDirectoryProjectAccess = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('upstream detail must not be returned'));
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest
        .fn()
        .mockResolvedValue([setting('allowed', true), setting('unavailable', true)]),
      listProjectNames: jest.fn().mockResolvedValue([]),
      verifyDirectoryProjectAccess,
    });

    await expect(list(context)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_UNAVAILABLE' });
  });

  it('fails closed when the enabled-service registry is unavailable', async () => {
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest.fn().mockRejectedValue(new Error('private store detail')),
      listProjectNames: jest.fn(),
      verifyDirectoryProjectAccess: jest.fn(),
    });

    await expect(list(context)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_UNAVAILABLE' });
  });

  it('fails closed when the project display directory is unavailable', async () => {
    const list = createAvailableProjectLister({
      listRiverchatSettings: jest.fn().mockResolvedValue([setting('enabled', true)]),
      listProjectNames: jest.fn().mockRejectedValue(new Error('private directory detail')),
      verifyDirectoryProjectAccess: jest.fn(),
    });

    await expect(list(context)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_UNAVAILABLE' });
  });
});
