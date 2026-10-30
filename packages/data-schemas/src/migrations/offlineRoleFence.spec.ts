import { createOfflineRoleFence } from './offlineRoleFence';
import { readdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  readdir: jest.fn(),
}));
jest.mock('node:os', () => ({ ...jest.requireActual('node:os'), networkInterfaces: jest.fn() }));

const platform = process.platform;
const scope = { roleName: 'USER' as const, tenantId: 'leaf' };
const operation = jest.fn();
const command = jest.fn();
const mongo = {
  connection: { readyState: 1, host: '127.0.0.1', db: { admin: () => ({ command }) } },
};
const fence = () => createOfflineRoleFence(mongo as unknown as typeof import('mongoose'));

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  jest.mocked(readdir).mockResolvedValue(['lo'] as never);
  jest
    .mocked(networkInterfaces)
    .mockReturnValue({ lo: [{ address: '127.0.0.1', internal: true } as never] });
  command.mockResolvedValue({
    parsed: { storage: { dbPath: '/data/db' }, net: { bindIp: '127.0.0.0' } },
  });
  operation.mockReset();
});
afterAll(() => Object.defineProperty(process, 'platform', { value: platform }));

test('refuses non-Linux maintenance', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  await expect(fence()(scope, operation)).rejects.toMatchObject({
    code: 'USER_ROLE_OFFLINE_LINUX_REQUIRED',
  });
  expect(operation).not.toHaveBeenCalled();
});
test('refuses an additional network interface', async () => {
  jest.mocked(readdir).mockResolvedValue(['lo', 'eth0'] as never);
  await expect(fence()(scope, operation)).rejects.toMatchObject({
    code: 'USER_ROLE_OFFLINE_NETWORK_NOT_ISOLATED',
  });
  expect(operation).not.toHaveBeenCalled();
});
test('refuses Mongo without explicit loopback binding', async () => {
  await expect(fence()(scope, operation)).rejects.toMatchObject({
    code: 'USER_ROLE_OFFLINE_MONGO_CONFIGURATION_INVALID',
  });
  expect(operation).not.toHaveBeenCalled();
});
