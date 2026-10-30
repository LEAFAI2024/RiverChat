import { configSchema } from './config';

const schema = configSchema.shape.systemRoleDirectory;

test('omitted configuration keeps the current role directory and legacy mapping is opt-in', () => {
  expect(schema.parse(undefined)).toBeUndefined();
  expect(schema.parse({ user: { tenantId: 'verified-tenant' } })).toEqual({
    user: { tenantId: 'verified-tenant', includeLegacyUnscoped: false },
  });
});

test.each(['', '  ', '__SYSTEM__'])(
  'invalid USER definition authority %j is rejected',
  (tenantId) => {
    expect(schema.safeParse({ user: { tenantId, includeLegacyUnscoped: true } }).success).toBe(
      false,
    );
  },
);

test('the authority accepts one USER definition, not caller-defined role or fallback mappings', () => {
  expect(
    schema.safeParse({ user: { tenantId: 'verified-tenant', fallbackTenantId: 'another' } })
      .success,
  ).toBe(false);
  expect(schema.safeParse({ admin: { tenantId: 'verified-tenant' } }).success).toBe(false);
  expect(
    schema.parse({ user: { tenantId: 'verified-tenant', includeLegacyUnscoped: true } }),
  ).toEqual({
    user: { tenantId: 'verified-tenant', includeLegacyUnscoped: true },
  });
});
