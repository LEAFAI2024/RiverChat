import { AsyncLocalStorage } from 'node:async_hooks';
import {
  PermissionBits,
  PermissionTypes,
  Permissions,
  ResourceType,
} from 'librechat-data-provider';
import { createWorkHandoffAuthority } from './authority';

const actor = { tenantId: 'tenant-a', userId: '507f1f77bcf86cd799439011' };

function fixture() {
  const tenantStorage = new AsyncLocalStorage<typeof actor>();
  const findUser = jest.fn(
    async (_query: {
      _id: string;
      tenantId: string;
    }): Promise<{
      provider: string;
      tenantId?: string;
      idOnTheSource: string;
      role: string;
    }> => ({
      provider: 'leaf',
      tenantId: actor.tenantId,
      idOnTheSource: '61',
      role: 'USER',
    }),
  );
  const getAgent = jest.fn(async (_query: { id: string; tenantId: string }) => ({
    _id: '507f191e810c19729de860ea',
    tenantId: actor.tenantId,
  }));
  const getRoleByName = jest.fn(async () => ({
    permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: true } },
  }));
  const principals = [{ principalType: 'USER', principalId: actor.userId }];
  const getUserPrincipals = jest.fn(async () => principals);
  const hasPermission = jest.fn(async () => true);
  const authority = createWorkHandoffAuthority({
    tenantStorage,
    findUser,
    getAgent,
    getRoleByName,
    getUserPrincipals,
    hasPermission,
  });
  return {
    authority,
    tenantStorage,
    findUser,
    getAgent,
    getRoleByName,
    getUserPrincipals,
    hasPermission,
    principals,
  };
}

it('resolves only a tenant-bound LEAF recipient under the recipient scope', async () => {
  const f = fixture();
  f.findUser.mockImplementationOnce(async (query) => {
    expect(f.tenantStorage.getStore()).toEqual(actor);
    expect(query).toEqual({ _id: actor.userId, tenantId: actor.tenantId });
    return { provider: 'leaf', tenantId: actor.tenantId, idOnTheSource: '61', role: 'USER' };
  });
  await expect(f.authority.findRecipient(actor.tenantId, actor.userId)).resolves.toEqual({
    tenantId: actor.tenantId,
    provider: 'leaf',
    leafUserId: '61',
  });
});

it.each([
  ['missing tenant', { provider: 'leaf', tenantId: undefined, idOnTheSource: '61', role: 'USER' }],
  ['another tenant', { provider: 'leaf', tenantId: 'tenant-b', idOnTheSource: '61', role: 'USER' }],
  [
    'another provider',
    { provider: 'local', tenantId: 'tenant-a', idOnTheSource: '61', role: 'USER' },
  ],
  [
    'missing source identity',
    { provider: 'leaf', tenantId: 'tenant-a', idOnTheSource: '', role: 'USER' },
  ],
])('refuses %s without invoking agent permissions', async (_case, user) => {
  const f = fixture();
  f.findUser.mockResolvedValue(user);
  await expect(f.authority.findRecipient(actor.tenantId, actor.userId)).resolves.toBeNull();
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(false);
  expect(f.getAgent).not.toHaveBeenCalled();
  expect(f.hasPermission).not.toHaveBeenCalled();
});

it('requires tenant-scoped agent, role USE, and resource VIEW for the same user', async () => {
  const f = fixture();
  f.getAgent.mockImplementationOnce(async (query) => {
    expect(f.tenantStorage.getStore()).toEqual(actor);
    expect(query).toEqual({ id: 'agent-a', tenantId: actor.tenantId });
    return { _id: '507f191e810c19729de860ea', tenantId: actor.tenantId };
  });
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(true);
  expect(f.getUserPrincipals).toHaveBeenCalledWith({
    userId: actor.userId,
    role: 'USER',
    idOnTheSource: '61',
  });
  expect(f.hasPermission).toHaveBeenCalledWith(
    f.principals,
    ResourceType.AGENT,
    '507f191e810c19729de860ea',
    PermissionBits.VIEW,
  );
});

it('refuses another-tenant agent and an unavailable permission service', async () => {
  const f = fixture();
  f.getAgent.mockResolvedValueOnce({ _id: '507f191e810c19729de860ea', tenantId: 'tenant-b' });
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(false);
  expect(f.hasPermission).not.toHaveBeenCalled();
  f.hasPermission.mockRejectedValueOnce(new Error('synthetic ACL outage'));
  await expect(f.authority.canUseAgent(actor, 'agent-a')).rejects.toThrow('synthetic ACL outage');
});

it('requires role-level USE and the resource ACL to return true', async () => {
  const f = fixture();
  f.getRoleByName.mockResolvedValueOnce({
    permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: false } },
  });
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(false);
  expect(f.hasPermission).not.toHaveBeenCalled();
  f.hasPermission.mockResolvedValueOnce(false);
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(false);
});

it('does not call ACL storage if no principals are resolved', async () => {
  const f = fixture();
  f.getUserPrincipals.mockResolvedValueOnce([]);
  await expect(f.authority.canUseAgent(actor, 'agent-a')).resolves.toBe(false);
  expect(f.hasPermission).not.toHaveBeenCalled();
});

it('propagates native-user, agent and role lookup failures instead of granting access', async () => {
  const f = fixture();
  const outage = new Error('synthetic lookup outage');
  f.findUser.mockRejectedValueOnce(outage);
  await expect(f.authority.findRecipient(actor.tenantId, actor.userId)).rejects.toBe(outage);
  f.getAgent.mockRejectedValueOnce(outage);
  await expect(f.authority.canUseAgent(actor, 'agent-a')).rejects.toBe(outage);
  f.getRoleByName.mockRejectedValueOnce(outage);
  await expect(f.authority.canUseAgent(actor, 'agent-a')).rejects.toBe(outage);
  f.getUserPrincipals.mockRejectedValueOnce(outage);
  await expect(f.authority.canUseAgent(actor, 'agent-a')).rejects.toBe(outage);
  expect(f.hasPermission).not.toHaveBeenCalled();
});
