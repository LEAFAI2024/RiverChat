import type { LocalizeFunction } from '~/common';
import { describeCadence } from '../cadence';

const localize: LocalizeFunction = (key, values) => `${key}:${JSON.stringify(values ?? {})}`;

describe('monthly schedule summaries', () => {
  it('describes the stored calendar day and time', () => {
    expect(
      describeCadence(
        { frequency: 'monthly', hour: 9, minute: 15, dayOfMonth: 3 },
        localize,
        'en-US',
      ),
    ).toBe('com_ui_schedule_runs_monthly:{"day":"3","time":"9:15 AM"}');
  });

  it.each([undefined, 0, 32, 1.5])('does not invent a date for invalid day %s', (dayOfMonth) => {
    expect(
      describeCadence({ frequency: 'monthly', hour: 9, minute: 0, dayOfMonth }, localize),
    ).toBe('com_ui_schedule_invalid_month_day:{}');
  });
});
