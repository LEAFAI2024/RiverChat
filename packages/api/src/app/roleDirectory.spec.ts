import { createUserRoleDirectoryReader } from './service';

test('role directory reader is lazy and fails until the host supplies base configuration', async () => {
  const reader = createUserRoleDirectoryReader();
  await expect(reader.getDirectory()).rejects.toThrow('USER_ROLE_DIRECTORY_READER_UNINITIALIZED');
  const read = jest.fn().mockResolvedValue({ config: {} });
  reader.initialize(read);
  expect(read).not.toHaveBeenCalled();
  expect(await reader.getDirectory()).toBeUndefined();
  expect(read).toHaveBeenCalledWith({ baseOnly: true });
});

test('definition authority is pinned per host and cannot change during an in-flight role operation', async () => {
  const a = createUserRoleDirectoryReader();
  const b = createUserRoleDirectoryReader();
  const policy = { tenantId: 'directory-a', includeLegacyUnscoped: true };
  const read = jest.fn().mockResolvedValue({ config: { systemRoleDirectory: { user: policy } } });
  a.initialize(read);
  expect(await a.getDirectory()).toEqual(policy);
  read.mockResolvedValue({
    config: { systemRoleDirectory: { user: { ...policy, tenantId: 'directory-b' } } },
  });
  expect(await a.getDirectory()).toEqual(policy);
  expect(read).toHaveBeenCalledTimes(1);
  b.initialize(read);
  expect((await b.getDirectory())?.tenantId).toBe('directory-b');
});

test('a configuration outage is propagated and can be retried without inventing a directory', async () => {
  const reader = createUserRoleDirectoryReader();
  const read = jest.fn().mockRejectedValue(new Error('CONFIG_UNAVAILABLE'));
  reader.initialize(read);
  await expect(reader.getDirectory()).rejects.toThrow('CONFIG_UNAVAILABLE');
  read.mockResolvedValue({ config: {} });
  expect(await reader.getDirectory()).toBeUndefined();
});

test('present but invalid directory configuration is rejected instead of treated as missing', async () => {
  const reader = createUserRoleDirectoryReader();
  reader.initialize(
    jest.fn().mockResolvedValue({ config: { systemRoleDirectory: { user: { tenantId: '' } } } }),
  );
  await expect(reader.getDirectory()).rejects.toThrow();
});

test('LEAF tenant authority maps local and LEAF system roles without a second configuration', async () => {
  const reader = createUserRoleDirectoryReader({ leafTenantId: 'verified-leaf' });
  reader.initialize(jest.fn().mockResolvedValue({ config: {} }));
  expect(await reader.getDirectory()).toEqual({
    tenantId: 'verified-leaf',
    includeLegacyUnscoped: true,
  });
});

test.each([
  [
    { tenantId: 'other-tenant', includeLegacyUnscoped: true },
    'USER_ROLE_DIRECTORY_LEAF_TENANT_MISMATCH',
  ],
  [
    { tenantId: 'verified-leaf', includeLegacyUnscoped: false },
    'USER_ROLE_DIRECTORY_LEAF_TENANT_MISMATCH',
  ],
])('conflicting role directory configuration fails closed', async (policy, error) => {
  const reader = createUserRoleDirectoryReader({ leafTenantId: 'verified-leaf' });
  reader.initialize(
    jest.fn().mockResolvedValue({ config: { systemRoleDirectory: { user: policy } } }),
  );
  await expect(reader.getDirectory()).rejects.toThrow(error);
});

test('a configured LEAF directory requires its authoritative identity tenant', async () => {
  const reader = createUserRoleDirectoryReader({});
  reader.initialize(
    jest
      .fn()
      .mockResolvedValue({
        config: {
          systemRoleDirectory: { user: { tenantId: 'verified-leaf', includeLegacyUnscoped: true } },
        },
      }),
  );
  await expect(reader.getDirectory()).rejects.toThrow('USER_ROLE_DIRECTORY_LEAF_TENANT_REQUIRED');
});
