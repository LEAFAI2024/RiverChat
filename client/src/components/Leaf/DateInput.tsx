import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Popover from '@radix-ui/react-popover';
import { Button, Input, usePopoverZIndex } from '@librechat/client';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import useLocalize from '~/hooks/useLocalize';

function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
    date.getUTCFullYear() >= 1 &&
    date.toISOString().slice(0, 10) === value
    ? date
    : null;
}

/** A date-only control shared by standalone and chat Work Order forms. */
export default function DateInput({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const zIndex = usePopoverZIndex();
  const layerStyle: CSSProperties & { '--work-calendar-layer': number } = {
    '--work-calendar-layer': zIndex,
  };
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => {
    const selected = parseDate(value);
    const today = new Date();
    return selected
      ? calendarDate(selected.getUTCFullYear(), selected.getUTCMonth(), 1)
      : calendarDate(today.getFullYear(), today.getMonth(), 1);
  });
  const firstDay = useRef<HTMLButtonElement>(null);
  const selectedDay = useRef<HTMLButtonElement>(null);
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const offset = month.getUTCDay();
  const days = calendarDate(year, monthIndex + 1, 0).getUTCDate();
  const rows = Math.ceil((offset + days) / 7);
  const invalid = value !== '' && parseDate(value) == null;
  const formatter = new Intl.DateTimeFormat(i18n.language, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
    calendar: 'gregory',
  });
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: 'short', timeZone: 'UTC' });
  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          const selected = parseDate(value);
          if (selected)
            setMonth(calendarDate(selected.getUTCFullYear(), selected.getUTCMonth(), 1));
        }
        setOpen(next);
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="text"
          placeholder={localize('com_ui_work_calendar_format')}
          maxLength={10}
          value={value}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`${localize('com_ui_work_calendar_open')}: ${label}`}
          >
            <CalendarDays aria-hidden="true" className="size-4" />
          </Button>
        </Popover.Trigger>
      </div>
      {invalid && (
        <p id={`${id}-error`} role="alert">
          {localize('com_ui_work_calendar_invalid')}
        </p>
      )}
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          aria-label={`${localize('com_ui_work_calendar_open')}: ${label}`}
          style={layerStyle}
          className="bg-surface-dialog border-border-medium pointer-events-auto z-(--work-calendar-layer) rounded-lg border p-3 shadow-lg"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (selectedDay.current ?? firstDay.current)?.focus();
          }}
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={localize('com_ui_work_calendar_previous')}
              disabled={year === 1 && monthIndex === 0}
              onClick={() => setMonth(calendarDate(year, monthIndex - 1, 1))}
            >
              <ChevronLeft aria-hidden="true" className="size-4" />
            </Button>
            <p aria-live="polite" className="text-text-primary font-semibold">
              {formatter.format(month)}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={localize('com_ui_work_calendar_next')}
              disabled={year === 9999 && monthIndex === 11}
              onClick={() => setMonth(calendarDate(year, monthIndex + 1, 1))}
            >
              <ChevronRight aria-hidden="true" className="size-4" />
            </Button>
          </div>
          <table aria-label={label}>
            <thead>
              <tr>
                {Array.from({ length: 7 }, (_, day) => (
                  <th key={day} scope="col" className="text-text-secondary p-1 text-xs font-normal">
                    {weekday.format(calendarDate(2026, 0, 4 + day))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, row) => (
                <tr key={row}>
                  {Array.from({ length: 7 }, (_, column) => {
                    const day = row * 7 + column - offset + 1;
                    if (day < 1 || day > days) return <td key={column} />;
                    const iso = calendarDate(year, monthIndex, day).toISOString().slice(0, 10);
                    const selected = iso === value;
                    let dayRef: typeof firstDay | undefined;
                    if (selected) dayRef = selectedDay;
                    else if (day === 1) dayRef = firstDay;
                    return (
                      <td key={column} className="p-0.5">
                        <Button
                          ref={dayRef}
                          type="button"
                          size="icon"
                          variant={selected ? 'submit' : 'ghost'}
                          aria-label={iso}
                          aria-pressed={selected}
                          onClick={() => choose(iso)}
                        >
                          {day}
                        </Button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-2"
            onClick={() => choose('')}
          >
            {localize('com_ui_work_calendar_clear')}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
