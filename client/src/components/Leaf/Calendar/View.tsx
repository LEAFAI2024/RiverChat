import { useContext } from 'react';
import { ThemeContext } from '@librechat/client';
import { Calendar, Willow, WillowDark } from '@svar-ui/react-calendar';
import type { CalendarEvent } from '@svar-ui/react-calendar';
import '@svar-ui/react-calendar/all.css';

/** Displays source-backed events; event persistence belongs to the owning service. */
export default function CalendarView({
  events,
  date,
  view,
}: {
  events: CalendarEvent[];
  date: Date;
  view: 'day' | 'week' | 'month';
}) {
  const { resolvedMode } = useContext(ThemeContext);
  const CalendarTheme = resolvedMode === 'dark' ? WillowDark : Willow;
  return (
    <div className="min-h-[36rem] flex-1">
      <CalendarTheme fonts={false}>
        <Calendar
          events={events}
          readonly
          date={date}
          view={view}
          views={['day', 'week', 'month']}
          toolbar={null}
        />
      </CalendarTheme>
    </div>
  );
}
