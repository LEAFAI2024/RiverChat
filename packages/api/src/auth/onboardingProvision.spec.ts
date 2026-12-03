import type { AppConfig, UserRecord } from '@librechat/data-schemas';
import { createUserOnce } from './provision';

it('marks only newly inserted federated accounts for onboarding', async () => {
  const existing = { _id: { toString: () => 'aaaaaaaaaaaaaaaaaaaaaaaa' }, email: 'test@example.test' } as UserRecord;
  const createUserIfAbsent = jest.fn().mockResolvedValueOnce({ ok: true, value: existing }).mockResolvedValueOnce({ ok: false, error: { code: 'user_exists' } });
  const input = { newUser: { email: existing.email, provider: 'ldap' }, email: existing.email, appConfig: {} as AppConfig,
    getAppConfig: jest.fn(), getBalanceConfig: () => null, strategyName: 'fixture',
    lookup: async () => ({ user: existing, error: null }), createUserIfAbsent, findBalanceByUser: jest.fn() };
  expect((await createUserOnce(input)).created).toBe(true);
  expect(createUserIfAbsent.mock.calls[0][0]).toMatchObject({ onboardingStatus: 'required' });
  const recovered = await createUserOnce(input);
  expect(recovered.created).toBe(false);
  expect(recovered.user?.onboardingStatus).toBeUndefined();
});
