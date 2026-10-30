import { getTenantId, getNativeTenantId, tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createRoleDirectory } from './roleDirectory';

const policy = { tenantId: 'canonical-tenant', includeLegacyUnscoped: true };

test.each([undefined, '__SYSTEM__', 'canonical-tenant'])(
  'the explicitly mapped system definitions resolve from %s',
  async (tenantId) => {
    const directory = createRoleDirectory(async () => policy);
    await tenantStorage.run({ tenantId, nativeDataScope: { kind: 'absent' } }, async () => {
      expect(await directory.resolve('USER')).toBe(policy.tenantId);
      expect(await directory.key('USER')).toBe('USER:canonical-tenant');
      expect(await directory.resolve('ADMIN')).toBe(policy.tenantId);
      expect(await directory.run('USER', async () => getTenantId())).toBe(policy.tenantId);
      expect(getTenantId()).toBe(tenantId);
      expect(getNativeTenantId()).toBeUndefined();
    });
  },
);

test('a different tenant keeps its own USER and cache namespace', async () => {
  const directory = createRoleDirectory(async () => policy);
  await tenantStorage.run({ tenantId: 'other-tenant' }, async () => {
    expect(await directory.resolve('USER')).toBe('other-tenant');
    expect(await directory.key('USER')).toBe('USER:other-tenant');
    expect(await directory.listFilter()).toEqual({});
  });
});

test('legacy access is opt-in; absent configuration preserves existing behavior', async () => {
  expect(await createRoleDirectory().resolve('USER')).toBeUndefined();
  const disabled = createRoleDirectory(async () => ({ ...policy, includeLegacyUnscoped: false }));
  expect(await disabled.resolve('USER')).toBeUndefined();
  expect(await disabled.listFilter()).toEqual({});
});

test.each(['', '  ', '__SYSTEM__'])(
  'invalid canonical tenant %j fails closed',
  async (tenantId) => {
    const directory = createRoleDirectory(async () => ({ ...policy, tenantId }));
    await expect(directory.resolve('USER')).rejects.toThrow('USER_ROLE_DIRECTORY_INVALID');
  },
);

test('MCP snapshot resolution uses the verified principal tenant, never the operator context', async () => {
  const directory = createRoleDirectory(async () => policy);
  await runAsSystem(async () => {
    expect(await directory.resolve('USER', { tenantId: 'other-tenant' })).toBe('other-tenant');
    expect(
      await directory.run('USER', async () => getTenantId(), { tenantId: 'other-tenant' }),
    ).toBe('other-tenant');
    expect(await directory.resolve('USER', { tenantId: undefined })).toBe(policy.tenantId);
    expect(getTenantId()).toBe('__SYSTEM__');
  });
});

test('failed role reads restore the identity scope', async () => {
  const directory = createRoleDirectory(async () => policy);
  await expect(
    directory.run('USER', async () => {
      throw new Error('DATABASE_DOWN');
    }),
  ).rejects.toThrow('DATABASE_DOWN');
  expect(getTenantId()).toBeUndefined();
});
