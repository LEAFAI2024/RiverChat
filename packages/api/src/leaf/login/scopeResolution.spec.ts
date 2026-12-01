import { createLeafNativeScopeResolver, assertDbNativeScopeMode } from './scopeResolution';
import { FoundationError } from '../foundation/types';

const principal = {
  nativeUserId: 'a'.repeat(24),
  provider: 'leaf',
  idOnTheSource: 'subject',
  createdAt: '2026-01-01T00:00:00.000Z',
  tenantId: 'identity',
};

it('rejects obsolete transition configuration instead of accepting another authority', () => {
  expect(() => assertDbNativeScopeMode()).not.toThrow();
  expect(() => assertDbNativeScopeMode('strict')).not.toThrow();
  expect(() => assertDbNativeScopeMode('registered-first')).toThrow('NATIVE_SCOPE_ROLLOUT_INVALID');
});

it.each([{ kind: 'absent' as const }, { kind: 'tenant' as const, tenantId: 'identity' }])(
  'returns only the registered DB scope %o',
  async (scope) => {
    const lookup = jest.fn().mockResolvedValue({ state: 'registered', scope });
    const resolver = createLeafNativeScopeResolver({ lookup });
    expect(await resolver.resolve(principal)).toEqual(scope);
    expect(lookup).toHaveBeenCalledWith(principal);
  },
);

it.each(['unregistered', 'pending-identity'] as const)(
  'denies an incomplete DB mapping (%s)',
  async (state) => {
    const resolver = createLeafNativeScopeResolver({ lookup: async () => ({ state }) });
    await expect(resolver.resolve(principal)).rejects.toMatchObject({
      code: 'NATIVE_SCOPE_UNREGISTERED',
    });
  },
);

it.each([new Error('DB unavailable'), new FoundationError('NATIVE_SCOPE_IDENTITY_MISMATCH')])(
  'propagates DB errors without another authority',
  async (error) => {
    const resolver = createLeafNativeScopeResolver({
      lookup: async () => {
        throw error;
      },
    });
    await expect(resolver.resolve(principal)).rejects.toBe(error);
  },
);
