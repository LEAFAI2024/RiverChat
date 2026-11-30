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
const {
  createLeafNativeScopeResolver,
} = require('../../../../packages/api/src/leaf/login/scopeResolution');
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

it.each(['strict', 'registered-first'])(
  'composes every LEAF caller with runtime mode %s',
  async (mode) => {
    mockDbResolve = createLeafNativeScopeResolver({
      mode,
      lookup: async () => ({ state: 'unregistered' }),
      legacy: { resolve: mockLegacyResolve },
    }).resolve;
    const authority = createConfiguredNativeNamespaceAuthority();
    if (mode === 'strict')
      await expect(authority.resolve(principal)).rejects.toMatchObject({
        code: 'NATIVE_SCOPE_UNREGISTERED',
      });
    else
      expect(await authority.resolve(principal)).toEqual({ kind: 'tenant', tenantId: 'identity' });
    expect(mockLegacyResolve).toHaveBeenCalledTimes(mode === 'strict' ? 0 : 1);
  },
);
it.each(['strict', 'registered-first'])(
  'uses DB scope and propagates DB failure in mode %s',
  async (mode) => {
    const lookup = jest.fn().mockResolvedValue({ state: 'registered', scope: { kind: 'absent' } });
    mockDbResolve = createLeafNativeScopeResolver({
      mode,
      lookup,
      legacy: { resolve: mockLegacyResolve },
    }).resolve;
    const authority = createConfiguredNativeNamespaceAuthority({ baseOnly: true });
    expect(await authority.resolve(principal)).toEqual({ kind: 'absent' });
    lookup.mockRejectedValue(new Error('DB_UNAVAILABLE'));
    await expect(authority.resolve(principal)).rejects.toThrow('DB_UNAVAILABLE');
    expect(mockLegacyResolve).not.toHaveBeenCalled();
  },
);
it('retains non-LEAF scope and disabled-LEAF legacy behavior without calling DB', async () => {
  mockDbResolve = jest.fn();
  mockLegacyResolve.mockResolvedValue(undefined);
  await createConfiguredNativeNamespaceAuthority().resolve({ ...principal, provider: 'local' });
  process.env.LEAF_LOGIN_ENABLED = 'false';
  await createConfiguredNativeNamespaceAuthority().resolve(principal);
  expect(mockLegacyResolve).toHaveBeenCalledTimes(2);
  expect(mockDbResolve).not.toHaveBeenCalled();
});
it('preserves base-only config reading for erasure legacy principals', async () => {
  const api = require('@librechat/api');
  const { getAppConfig } = require('~/server/services/Config');
  createConfiguredNativeNamespaceAuthority({ baseOnly: true });
  const options = api.createLeafNativeNamespaceAuthority.mock.calls.at(-1)[0];
  await options.loadConfig();
  expect(getAppConfig).toHaveBeenCalledWith({ baseOnly: true });
});

it('passes the fixed base-only selector for LEAF erasure while other callers retain normal legacy source', async () => {
  const normalLegacy = {
    resolve: jest.fn(async () => ({ kind: 'tenant', tenantId: 'normal-source' })),
  };
  const baseLegacy = { resolve: jest.fn(async () => ({ kind: 'absent' })) };
  mockDbResolve = jest.fn((current, source) =>
    createLeafNativeScopeResolver({
      mode: 'registered-first',
      lookup: async () => ({ state: 'unregistered' }),
      legacy: normalLegacy,
      baseOnlyLegacy: baseLegacy,
      legacySource: source,
    }).resolve(current),
  );
  expect(
    await createConfiguredNativeNamespaceAuthority({ baseOnly: true }).resolve(principal),
  ).toEqual({ kind: 'absent' });
  expect(await createConfiguredNativeNamespaceAuthority().resolve(principal)).toEqual({
    kind: 'tenant',
    tenantId: 'normal-source',
  });
  expect(mockDbResolve).toHaveBeenNthCalledWith(1, principal, 'base-only');
  expect(mockDbResolve).toHaveBeenNthCalledWith(2, principal, undefined);
  expect(baseLegacy.resolve).toHaveBeenCalledTimes(1);
  expect(normalLegacy.resolve).toHaveBeenCalledTimes(1);
});
