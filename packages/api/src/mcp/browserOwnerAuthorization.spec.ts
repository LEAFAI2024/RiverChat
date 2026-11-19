import { createBrowserOwnerAuthorizer } from './browserOwnerAuthorization';

const getUserById = jest.fn();
const getRoleByName = jest.fn();
const getConvo = jest.fn();
const withTenant = jest.fn(async (_tenant: string, fn: () => Promise<unknown>) => fn());
const authorize = createBrowserOwnerAuthorizer({
  getUserById,
  getRoleByName,
  getConvo,
  runAsSystem: async (fn) => fn(),
  withTenant: (tenant, fn) => withTenant(tenant, fn) as ReturnType<typeof fn>,
});

beforeEach(() => {
  jest.clearAllMocks();
  getUserById.mockResolvedValue({ tenantId: 'tenant', role: 'USER' });
  getRoleByName.mockResolvedValue({ permissions: { BROWSER: { USE: true } } });
  getConvo.mockResolvedValue({ conversationId: 'chat' });
});
it('checks fresh owner, role and conversation in verified tenant', async () => {
  expect(await authorize('user', 'tenant', 'chat')).toBe(true);
  expect(withTenant).toHaveBeenCalledWith('tenant', expect.any(Function));
  expect(getConvo).toHaveBeenCalledWith('user', 'chat');
});
it.each([
  { tenantId: 'other' },
  { tenantId: 'tenant', agentTriggerDeletionStartedAt: new Date() },
  null,
])('denies invalid owner %p', async (user) => {
  getUserById.mockResolvedValue(user);
  expect(await authorize('user', 'tenant', 'chat')).toBe(false);
  expect(getConvo).not.toHaveBeenCalled();
});
it('denies a LEAF principal when LEAF login is disabled', async () => {
  const previous = process.env.LEAF_LOGIN_ENABLED;
  process.env.LEAF_LOGIN_ENABLED = 'false';
  try {
    getUserById.mockResolvedValue({ tenantId: 'tenant', provider: 'leaf' });
    expect(await authorize('user', 'tenant', 'chat')).toBe(false);
    expect(getConvo).not.toHaveBeenCalled();
    process.env.LEAF_LOGIN_ENABLED = 'true';
    expect(await authorize('user', 'tenant', 'chat')).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
    else process.env.LEAF_LOGIN_ENABLED = previous;
  }
});
it('denies revoked permission or missing conversation', async () => {
  getRoleByName.mockResolvedValueOnce({ permissions: {} });
  expect(await authorize('user', 'tenant', 'chat')).toBe(false);
  getConvo.mockResolvedValueOnce(null);
  expect(await authorize('user', 'tenant', 'chat')).toBe(false);
});
