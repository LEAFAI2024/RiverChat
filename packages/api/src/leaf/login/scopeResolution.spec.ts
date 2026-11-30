import { createLeafNativeScopeResolver, parseNativeScopeRolloutMode } from './scopeResolution';
import type { LeafNativeNamespaceAuthority } from './namespace';
import { FoundationError } from '../foundation/types';

const principal = {
  nativeUserId: 'a'.repeat(24),
  provider: 'leaf',
  idOnTheSource: 'subject',
  createdAt: '2026-01-01T00:00:00.000Z',
  tenantId: 'identity',
};

it('defaults to strict and rejects unknown rollout values', () => {
  expect(parseNativeScopeRolloutMode()).toBe('strict');
  expect(() => parseNativeScopeRolloutMode('true')).toThrow('NATIVE_SCOPE_ROLLOUT_INVALID');
});

it('uses the registered scope without consulting a contradictory legacy authority', async () => {
  const legacy = { resolve: jest.fn(async () => ({ kind: 'tenant' as const, tenantId: 'wrong' })) };
  const resolver = createLeafNativeScopeResolver({
    mode: 'registered-first',
    legacy,
    lookup: async () => ({ state: 'registered', scope: { kind: 'absent' } }),
  });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'absent' });
  expect(legacy.resolve).not.toHaveBeenCalled();
});

it('preserves an unregistered named identity and existing legacy absent authority only in explicit transition', async () => {
  const legacy: { resolve: jest.MockedFunction<LeafNativeNamespaceAuthority['resolve']> } = {
    resolve: jest
      .fn<
        ReturnType<LeafNativeNamespaceAuthority['resolve']>,
        Parameters<LeafNativeNamespaceAuthority['resolve']>
      >()
      .mockResolvedValue(undefined),
  };
  const resolver = createLeafNativeScopeResolver({
    mode: 'registered-first',
    legacy,
    lookup: async () => ({ state: 'unregistered' }),
  });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'tenant', tenantId: 'identity' });
  legacy.resolve.mockResolvedValueOnce({ kind: 'absent' });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'absent' });
});

it.each(['strict', 'registered-first'] as const)(
  'never falls back for an incomplete registered identity (%s)',
  async (mode) => {
    const legacy = { resolve: jest.fn(async () => ({ kind: 'absent' as const })) };
    const resolver = createLeafNativeScopeResolver({
      mode,
      legacy,
      lookup: async () => ({ state: 'pending-identity' }),
    });
    await expect(resolver.resolve(principal)).rejects.toMatchObject({
      code: 'NATIVE_SCOPE_UNREGISTERED',
    });
    expect(legacy.resolve).not.toHaveBeenCalled();
  },
);

it.each([new Error('DB unavailable'), new FoundationError('NATIVE_SCOPE_IDENTITY_MISMATCH')])(
  'never falls back on lookup failure',
  async (error) => {
    const legacy = { resolve: jest.fn(async () => ({ kind: 'absent' as const })) };
    const resolver = createLeafNativeScopeResolver({
      mode: 'registered-first',
      legacy,
      lookup: async () => {
        throw error;
      },
    });
    await expect(resolver.resolve(principal)).rejects.toBe(error);
    expect(legacy.resolve).not.toHaveBeenCalled();
  },
);

it('keeps strict unregistered principals denied', async () => {
  const legacy = { resolve: jest.fn(async () => ({ kind: 'absent' as const })) };
  const resolver = createLeafNativeScopeResolver({
    mode: 'strict',
    legacy,
    lookup: async () => ({ state: 'unregistered' }),
  });
  await expect(resolver.resolve(principal)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });
  expect(legacy.resolve).not.toHaveBeenCalled();
});

it('uses a registration imported during legacy authority I/O instead of the stale legacy scope', async () => {
  const lookup = jest
    .fn()
    .mockResolvedValueOnce({ state: 'unregistered' })
    .mockResolvedValueOnce({
      state: 'registered',
      scope: { kind: 'tenant', tenantId: 'new-native' },
    });
  const resolver = createLeafNativeScopeResolver({
    mode: 'registered-first',
    lookup,
    legacy: { resolve: async () => ({ kind: 'absent' }) },
  });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'tenant', tenantId: 'new-native' });
  expect(lookup).toHaveBeenCalledTimes(2);
});

it('does not return legacy scope if registration becomes incomplete during authority I/O', async () => {
  const lookup = jest
    .fn()
    .mockResolvedValueOnce({ state: 'unregistered' })
    .mockResolvedValueOnce({ state: 'pending-identity' });
  const resolver = createLeafNativeScopeResolver({
    mode: 'registered-first',
    lookup,
    legacy: { resolve: async () => ({ kind: 'absent' }) },
  });
  await expect(resolver.resolve(principal)).rejects.toMatchObject({
    code: 'NATIVE_SCOPE_UNREGISTERED',
  });
});

it('preserves explicitly selected erasure base-only legacy source for LEAF while DB still takes precedence', async () => {
  const normal = {
    resolve: jest.fn(async () => ({ kind: 'tenant' as const, tenantId: 'normal' })),
  };
  const base = { resolve: jest.fn(async () => ({ kind: 'absent' as const })) };
  const lookup = jest.fn().mockResolvedValue({ state: 'unregistered' });
  const resolver = createLeafNativeScopeResolver({
    mode: 'registered-first',
    lookup,
    legacy: normal,
    baseOnlyLegacy: base,
    legacySource: 'base-only',
  });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'absent' });
  expect(base.resolve).toHaveBeenCalledTimes(1);
  expect(normal.resolve).not.toHaveBeenCalled();
  lookup.mockResolvedValue({ state: 'registered', scope: { kind: 'tenant', tenantId: 'db' } });
  expect(await resolver.resolve(principal)).toEqual({ kind: 'tenant', tenantId: 'db' });
  expect(base.resolve).toHaveBeenCalledTimes(1);
});
it('denies a missing base-only authority in transition rather than using normal legacy authority', () => {
  expect(() =>
    createLeafNativeScopeResolver({
      mode: 'registered-first',
      lookup: async () => ({ state: 'unregistered' }),
      legacySource: 'base-only',
      legacy: { resolve: async () => ({ kind: 'absent' }) },
    }),
  ).toThrow('NATIVE_SCOPE_ROLLOUT_INVALID');
});
