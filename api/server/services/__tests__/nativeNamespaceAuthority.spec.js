const mockLegacyResolve = jest.fn();
let mockDbResolve;
jest.mock('@librechat/api', () => ({
  createLeafNativeNamespaceAuthority: jest.fn(() => ({ resolve: mockLegacyResolve })),
  readLeafNativeNamespaceAuthorityFile: jest.fn(),
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));
jest.mock('../leaf', () => ({
  resolveRegisteredNativeNamespace: (...args) => mockDbResolve(...args),
}));
const { createConfiguredNativeNamespaceAuthority } = require('../nativeNamespaceAuthority');
const principal = {
  nativeUserId: 'a'.repeat(24),
  provider: 'leaf',
  idOnTheSource: 'source',
  createdAt: '2026-01-01T00:00:00.000Z',
  tenantId: 'identity',
};
const previous = process.env.LEAF_LOGIN_ENABLED;
beforeEach(() => {
  process.env.LEAF_LOGIN_ENABLED = 'true';
  mockLegacyResolve.mockReset();
});
afterAll(() => {
  if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
  else process.env.LEAF_LOGIN_ENABLED = previous;
});

it.each([false, true])(
  'uses only the DB authority for an active LEAF user (baseOnly %s)',
  async (baseOnly) => {
    mockDbResolve = jest.fn().mockResolvedValue({ kind: 'tenant', tenantId: 'identity' });
    const authority = createConfiguredNativeNamespaceAuthority({ baseOnly });
    expect(await authority.resolve(principal)).toEqual({ kind: 'tenant', tenantId: 'identity' });
    expect(mockDbResolve).toHaveBeenCalledWith(principal);
    expect(mockLegacyResolve).not.toHaveBeenCalled();
    mockDbResolve.mockRejectedValue(new Error('DB_UNAVAILABLE'));
    await expect(authority.resolve(principal)).rejects.toThrow('DB_UNAVAILABLE');
    expect(mockLegacyResolve).not.toHaveBeenCalled();
  },
);

it('retains non-LEAF behavior and sends disabled LEAF to the denying runtime', async () => {
  mockDbResolve = jest.fn().mockRejectedValue(new Error('LEAF_LOGIN_DISABLED'));
  mockLegacyResolve.mockResolvedValue(undefined);
  await createConfiguredNativeNamespaceAuthority().resolve({ ...principal, provider: 'local' });
  process.env.LEAF_LOGIN_ENABLED = 'false';
  await expect(createConfiguredNativeNamespaceAuthority().resolve(principal)).rejects.toThrow(
    'LEAF_LOGIN_DISABLED',
  );
  expect(mockLegacyResolve).toHaveBeenCalledTimes(1);
  expect(mockDbResolve).toHaveBeenCalledWith(principal);
});
