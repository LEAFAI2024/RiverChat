import type { ServerRequest } from '~/types';
import { createBrowserAccessMutationHandler, revokeBrowserAccessAfterLogout } from './access';
import * as registry from '../mcp/browserUiRunRegistry';

describe('RiverChat Browser access mutation delivery', () => {
  const req = { user: { id: 'owner' } } as ServerRequest;
  afterEach(() => jest.restoreAllMocks());

  it('delivers committed logout only, without rereading permissions or ending the Browser', async () => {
    const revoke = jest
      .spyOn(registry, 'revokeBrowserUiAccess')
      .mockResolvedValue({ matched: 1, revoked: 1, failed: 0 });
    await revokeBrowserAccessAfterLogout(req, 503);
    expect(revoke).not.toHaveBeenCalled();
    await revokeBrowserAccessAfterLogout(req, 200);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith({ actorIds: ['owner'] });
  });

  it('reads the committed target role once for an affected tenant, not once per user', async () => {
    jest
      .spyOn(registry, 'browserUiAccessTargets')
      .mockReturnValue([{ tenantId: 'tenant', actorIds: ['owner-1', 'owner-2'] }]);
    const revoke = jest
      .spyOn(registry, 'revokeBrowserUiAccess')
      .mockResolvedValue({ matched: 2, revoked: 2, failed: 0 });
    const getRoleByName = jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: false } } });
    await createBrowserAccessMutationHandler({ getRoleByName })(req, ['owner-1', 'owner-2'], {
      roleName: 'target',
    });
    expect(getRoleByName).toHaveBeenCalledTimes(1);
    expect(getRoleByName).toHaveBeenCalledWith('target');
    expect(revoke).toHaveBeenCalledWith({ actorIds: ['owner-1', 'owner-2'], tenantId: 'tenant' });
  });

  it('keeps allowed destinations and does no reads when no active Browser is affected', async () => {
    const targets = jest
      .spyOn(registry, 'browserUiAccessTargets')
      .mockReturnValue([{ tenantId: 'tenant', actorIds: ['owner'] }]);
    const revoke = jest.spyOn(registry, 'revokeBrowserUiAccess');
    const getRoleByName = jest.fn().mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
    const handler = createBrowserAccessMutationHandler({ getRoleByName });
    await handler(req, ['owner'], { roleName: 'target' });
    expect(revoke).not.toHaveBeenCalled();
    getRoleByName.mockClear();
    targets.mockReturnValue([]);
    await handler(req, ['inactive-owner'], { roleName: 'target' });
    expect(getRoleByName).not.toHaveBeenCalled();
  });

  it('does not translate a failed authority read into a revocation', async () => {
    jest
      .spyOn(registry, 'browserUiAccessTargets')
      .mockReturnValue([{ tenantId: 'tenant', actorIds: ['owner'] }]);
    const revoke = jest.spyOn(registry, 'revokeBrowserUiAccess');
    const handler = createBrowserAccessMutationHandler({
      getRoleByName: jest.fn().mockRejectedValue(new Error('authority unavailable')),
    });
    await expect(handler(req, ['owner'], { roleName: 'target' })).rejects.toThrow(
      'authority unavailable',
    );
    expect(revoke).not.toHaveBeenCalled();
  });

  it('surfaces incomplete remote delivery without claiming cleanup or undoing the auth mutation', async () => {
    jest
      .spyOn(registry, 'revokeBrowserUiAccess')
      .mockResolvedValue({ matched: 1, revoked: 0, failed: 1 });
    await expect(revokeBrowserAccessAfterLogout(req, 200)).rejects.toThrow(
      'BROWSER_REVOCATION_UNAVAILABLE',
    );
  });
});
