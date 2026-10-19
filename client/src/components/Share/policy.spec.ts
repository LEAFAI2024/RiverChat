import { shouldLockSharedLanguage } from './policy';

describe('shouldLockSharedLanguage', () => {
  it('locks shared language when LEAF login is enabled', () => {
    expect(shouldLockSharedLanguage(false, true)).toBe(true);
  });

  it('respects the deployment language policy when LEAF login is disabled', () => {
    expect(shouldLockSharedLanguage(true, false)).toBe(true);
    expect(shouldLockSharedLanguage(false, false)).toBe(false);
  });
});
