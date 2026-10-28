import { PrincipalType } from 'librechat-data-provider';
import { capabilityStore, generateCapabilityCheck } from '../../middleware/capabilities';
import { withFreshCapability } from './freshCapability';

it('rechecks changed grants even when the surrounding request cached an earlier grant', async () => {
  let granted = true;
  const principals = jest
    .fn()
    .mockResolvedValue([{ principalType: PrincipalType.ROLE, principalId: 'ADMIN' }]);
  const check = jest.fn(async () => granted);
  const { hasCapability } = generateCapabilityCheck({
    getUserPrincipals: principals,
    hasCapabilityForPrincipals: check,
  });
  const user = { id: 'admin', role: 'ADMIN', tenantId: 'tenant' };
  await capabilityStore.run({ principals: new Map(), results: new Map() }, async () => {
    expect(await hasCapability(user, 'manage:users')).toBe(true);
    granted = false;
    expect(await hasCapability(user, 'manage:users')).toBe(true);
    expect(await withFreshCapability(() => hasCapability(user, 'manage:users'))).toBe(false);
  });
  expect(principals).toHaveBeenCalledTimes(2);
  expect(check).toHaveBeenCalledTimes(2);
});
