import { scheduleFileHold, SCHEDULE_FILE_HOLD } from './types';

describe('recurring attachment hold', () => {
  it('preserves the existing weekly hold and lifetime cap', () => {
    expect(scheduleFileHold({ frequency: 'weekly', hour: 9, minute: 0 })).toBe(SCHEDULE_FILE_HOLD);
    expect(scheduleFileHold()).toBe(SCHEDULE_FILE_HOLD);
  });

  it('bridges a monthly missing-date gap without making uploads permanent', () => {
    const hold = scheduleFileHold({ frequency: 'monthly', hour: 9, minute: 0, dayOfMonth: 31 });
    expect(hold.renewMs).toBe(63 * 24 * 60 * 60 * 1000);
    expect(hold.maxLifetimeMs).toBe(SCHEDULE_FILE_HOLD.maxLifetimeMs);
    expect(hold.renewMs).toBeLessThan(hold.maxLifetimeMs);
  });
});
