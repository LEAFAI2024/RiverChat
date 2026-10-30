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
