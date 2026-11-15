import { useContext, useRef } from 'react';
import { ThemeContext } from '@librechat/client';
import { Calendar as MiniCalendar } from '@svar-ui/react-core';
import { Calendar, Willow, WillowDark } from '@svar-ui/react-calendar';
import type { CalendarEvent, CalendarInstanceApi } from '@svar-ui/react-calendar';
import '@svar-ui/react-calendar/all.css';

/** Displays source-backed events; event persistence belongs to the owning service. */
export default function CalendarView({
  events,
  date,
  view,
  onSelectEvent,
  onDateChange,
  onMoveEvent,
  readOnly = true,
}: {
  events: CalendarEvent[];
  date: Date;
  view: 'day' | 'week' | 'month';
  onSelectEvent?: (id: string | number) => void;
  onDateChange?: (date: Date) => void;
  onMoveEvent?: (id: string | number, change: Partial<CalendarEvent>) => void;
  readOnly?: boolean;
}) {
  const moveRef = useRef(onMoveEvent);
  moveRef.current = onMoveEvent;
  const { resolvedMode } = useContext(ThemeContext);
  const CalendarTheme = resolvedMode === 'dark' ? WillowDark : Willow;
  return (
    <div className="h-full min-h-0 w-full [&>.wx-theme]:h-full">
      <CalendarTheme fonts={false}>
        <div className="flex h-full min-h-0 min-w-0">
          <aside className="hidden shrink-0 overflow-auto p-2 lg:block">
            <MiniCalendar
              value={date}
              onChange={({ value }) => {
                if (value) onDateChange?.(value);
              }}
            />
          </aside>
          <div className="min-h-0 min-w-0 flex-1">
            <Calendar
              events={events}
              readonly={readOnly}
              init={(api: CalendarInstanceApi) => {
                api.intercept('move-event', (payload) => {
                  if ('id' in payload && 'event' in payload && payload.id != null) {
                    moveRef.current?.(payload.id, payload.event);
                  }
                  return false;
                });
                api.intercept('update-event', () => false);
                api.intercept('add-event', () => false);
                api.intercept('delete-event', () => false);
              }}
              date={date}
              view={view}
              views={['day', 'week', 'month']}
              onSelectEvent={({ id }: { id: string | number | null }) => {
                if (id != null) onSelectEvent?.(id);
              }}
              toolbar={null}
            />
          </div>
        </div>
      </CalendarTheme>
    </div>
  );
}
