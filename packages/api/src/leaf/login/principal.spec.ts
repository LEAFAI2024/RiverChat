import type { ContextRequest } from '../../middleware/tenant';
import type { NativeLeafUser } from './provision';
import { bindNativeDataScope, resolveNativeRequestTenantId } from '../../middleware/tenant';
import { createActionPrincipalGuard } from './principal';

function setup() {
  const createdAt = '2026-10-01T00:00:00.000Z';
  const request: ContextRequest = {
    headers: {},
    user: {
      id: 'owner',
      provider: 'leaf',
      idOnTheSource: 'subject',
      tenantId: 'business',
      createdAt,
    },
  };
  bindNativeDataScope(request, { kind: 'absent' });
  const current: NativeLeafUser = {
    _id: { toString: () => 'owner' },
    provider: 'leaf',
    role: 'USER',
    idOnTheSource: 'subject',
    tenantId: 'business',
    createdAt: new Date(createdAt),
  };
  const check = createActionPrincipalGuard(request, () => resolveNativeRequestTenantId(request));
  return { request, current, check };
}

test('deferred action accepts unchanged named identity with an explicitly absent native namespace', () => {
  const { current, check } = setup();
  expect(check(current)).toBe(true);
});

test.each([
  { idOnTheSource: 'another-subject' },
  { tenantId: 'another-business' },
  { createdAt: '2026-10-02T00:00:00.000Z' },
  { createdAt: 'invalid timestamp' },
  { createdAt: undefined },
])('fresh persistent identity change %j cannot reuse a prior namespace proof', (change) => {
  const { current, check } = setup();
  expect(check({ ...current, ...change })).toBe(false);
});

test('removing the persistent tenant field cannot reuse a named identity proof', () => {
  const { current, check } = setup();
  delete current.tenantId;
  expect(check(current)).toBe(false);
});

test('mutating the admitted request subject rejects the delayed action', () => {
  const { request, current, check } = setup();
  if (!request.user) throw new Error('TEST_PRINCIPAL_MISSING');
  request.user.idOnTheSource = 'changed';
  expect(check(current)).toBe(false);
});

test('changing the native namespace getter rejects the delayed action', () => {
  const { request, current } = setup();
  let nativeTenant: string | undefined;
  const check = createActionPrincipalGuard(request, () => nativeTenant);
  nativeTenant = 'foreign-native';
  expect(check(current)).toBe(false);
});
