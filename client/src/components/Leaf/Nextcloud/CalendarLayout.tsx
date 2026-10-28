import { useState } from 'react';
import { Button } from '@librechat/client';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TranslationKeys } from '~/hooks';
import { ConnectionNotice } from './WorkspacePrimitives';
import { useLocalize } from '~/hooks';

function getMonthDays(year: number, month: number) {
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPreviousMonth = new Date(year, month, 0).getDate();
  const count = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;

  return Array.from({ length: count }, (_, index) => {
    const day = index - firstWeekday + 1;
    if (day < 1) return { day: daysInPreviousMonth + day, outside: true };
    if (day > daysInMonth) return { day: day - daysInMonth, outside: true };
    return { day, outside: false };
  });
}

export default function CalendarLayout({
  connectionMessage,
  connectionVariant,
}: {
  connectionMessage: TranslationKeys;
  connectionVariant: 'error' | 'warning';
}) {
  const localize = useLocalize();
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const days = getMonthDays(visibleMonth.getFullYear(), visibleMonth.getMonth());
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(
    visibleMonth,
  );
  const weekdays: TranslationKeys[] = [
    'com_ui_nextcloud_weekday_mon',
    'com_ui_nextcloud_weekday_tue',
    'com_ui_nextcloud_weekday_wed',
    'com_ui_nextcloud_weekday_thu',
    'com_ui_nextcloud_weekday_fri',
    'com_ui_nextcloud_weekday_sat',
    'com_ui_nextcloud_weekday_sun',
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-label={localize('com_ui_nextcloud_previous_month')}
            onClick={() =>
              setVisibleMonth((month) => new Date(month.getFullYear(), month.getMonth() - 1, 1))
            }
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-label={localize('com_ui_nextcloud_next_month')}
            onClick={() =>
              setVisibleMonth((month) => new Date(month.getFullYear(), month.getMonth() + 1, 1))
            }
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
          <h2 className="ml-2 min-w-36 font-semibold" aria-live="polite">
            {monthLabel}
          </h2>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const now = new Date();
            setVisibleMonth(new Date(now.getFullYear(), now.getMonth(), 1));
          }}
        >
          {localize('com_ui_nextcloud_today')}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
        <div className="mb-4">
          <ConnectionNotice message={connectionMessage} variant={connectionVariant} />
        </div>
        <div className="border-border-light grid grid-cols-7 border-t border-l">
          {weekdays.map((weekday) => (
            <div
              key={weekday}
              className="bg-surface-secondary text-text-secondary border-border-light border-r border-b px-2 py-2 text-center text-xs font-medium sm:text-sm"
            >
              {localize(weekday)}
            </div>
          ))}
          {days.map(({ day, outside }, index) => (
            <div
              key={`${index}-${day}`}
              className={`border-border-light min-h-16 border-r border-b p-2 text-sm sm:min-h-24 ${
                outside
                  ? 'bg-surface-secondary text-text-secondary'
                  : 'bg-surface-primary text-text-primary'
              }`}
            >
              <span>{day}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
