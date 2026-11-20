import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Workspace from './Workspace';

jest.mock(
  './View',
  () =>
    ({
      onSelectEvent,
      onMoveEvent,
    }: {
      onSelectEvent: (id: string) => void;
      onMoveEvent: (id: string, value: { start: Date; end: Date }) => void;
    }) => (
      <div>
        <button onClick={() => onSelectEvent('event-1')}>calendar-view</button>
        <button
          onClick={() =>
            onMoveEvent('event-1', {
              start: new Date('2026-11-09T03:00:00Z'),
              end: new Date('2026-11-09T04:00:00Z'),
            })
          }
        >
          move-event
        </button>
      </div>
    ),
);
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'owner' } }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jest.mock('@ariakit/react', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    MenuButton: ({
      render,
      children,
      ...props
    }: {
      render: React.ReactElement;
      children: React.ReactNode;
    } & React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      mockReact.cloneElement(render, props, children),
  };
});
jest.mock('@librechat/client', () => ({
  Button: ({
    variant: _variant,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => <button {...props} />,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) => <label {...props} />,
  Alert: ({
    variant: _variant,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & { variant?: string }) => (
    <div role="alert" {...props} />
  ),
  DropdownPopup: ({
    trigger,
    items,
    isOpen,
    setIsOpen,
  }: {
    trigger: React.ReactNode;
    items: Array<{
      id?: string;
      label?: string;
      separate?: boolean;
      ariaRole?: string;
      ariaChecked?: boolean;
      onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
    }>;
    isOpen: boolean;
    setIsOpen: (open: boolean) => void;
  }) => (
    <>
      {jest
        .requireActual<typeof import('react')>('react')
        .cloneElement(trigger as React.ReactElement<{ onClick?: () => void }>, {
          onClick: () => setIsOpen(!isOpen),
        })}
      {isOpen && (
        <div role="menu">
          {items.map((item, index) =>
            item.separate ? (
              <hr key={`separator-${index}`} />
            ) : (
              <button
                key={item.id}
                type="button"
                role={item.ariaRole ?? 'menuitem'}
                aria-checked={item.ariaChecked}
                onClick={(event) => {
                  item.onClick?.(event);
                  setIsOpen(false);
                }}
              >
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  ),
}));

function renderCalendar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
});

it('saves an event and refreshes the displayed source', async () => {
  const read = jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [] });
  const create = jest.spyOn(dataService, 'createCalendarEvent').mockResolvedValue({
    id: '0f359940-950e-48b1-a59c-00a0cb86e632',
    revision: 0,
    title: 'Meeting',
    start: '2026-11-09T01:00:00Z',
    end: '2026-11-09T02:00:00Z',
    timezone: 'Asia/Singapore',
    allDay: false,
  });
  renderCalendar();
  await screen.findByText('calendar-view');
  fireEvent.click(screen.getByText('com_ui_calendar_add'));
  fireEvent.change(screen.getByLabelText('com_ui_calendar_event_title'), {
    target: { value: 'Meeting' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_start'), {
    target: { value: '2026-11-09T09:00' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_end'), {
    target: { value: '2026-11-09T10:00' },
  });
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Meeting', allDay: false }),
      expect.any(String),
    ),
  );
  await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
});

it('shows a loading failure instead of an empty calendar', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockRejectedValue(new Error('offline'));
  renderCalendar();
  expect(await screen.findByText('com_ui_calendar_load_failed')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_calendar_empty')).not.toBeInTheDocument();
});

it('uses compact mobile navigation and a floating add-event action', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [] });
  renderCalendar();

  const controls = screen.getByTestId('calendar-mobile-controls');
  expect(screen.getByTestId('calendar-mobile-add-event')).toHaveClass('md:hidden');

  fireEvent.click(controls);
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'com_ui_calendar_week' }));
  expect(controls).toHaveTextContent('com_ui_calendar_week');

  fireEvent.click(screen.getByTestId('calendar-mobile-add-event'));
  expect(await screen.findByLabelText('com_ui_calendar_event_title')).toBeInTheDocument();
  expect(screen.queryByTestId('calendar-mobile-add-event')).not.toBeInTheDocument();
});

it('loads additional event pages rather than silently hiding them', async () => {
  const cursor = { id: '0f359940-950e-48b1-a59c-00a0cb86e632', start: '2026-11-09T01:00:00Z' };
  const read = jest
    .spyOn(dataService, 'getCalendarEvents')
    .mockResolvedValueOnce({ events: [], nextCursor: cursor })
    .mockResolvedValueOnce({ events: [] });
  renderCalendar();
  fireEvent.click(await screen.findByText('com_ui_calendar_more'));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[1][2]).toEqual(cursor);
  await waitFor(() => expect(screen.queryByText('com_ui_calendar_more')).not.toBeInTheDocument());
});

it('shows an updated event only once if it appears on two pages', async () => {
  const event = {
    id: '0f359940-950e-48b1-a59c-00a0cb86e632',
    revision: 1,
    title: 'Old title',
    start: '2026-11-09T01:00:00Z',
    end: '2026-11-09T02:00:00Z',
    timezone: 'Asia/Singapore',
    allDay: false,
  };
  jest
    .spyOn(dataService, 'getCalendarEvents')
    .mockResolvedValueOnce({ events: [event], nextCursor: { id: event.id, start: event.start } })
    .mockResolvedValueOnce({ events: [{ ...event, title: 'New title', revision: 2 }] });
  renderCalendar();
  fireEvent.click(await screen.findByText('com_ui_calendar_more'));
  await screen.findByText(/New title/);
  expect(screen.queryByText(/Old title/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/New title/)).toHaveLength(1);
});

it('requires confirmation before deleting an event', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({
    events: [
      {
        id: '0f359940-950e-48b1-a59c-00a0cb86e632',
        revision: 2,
        title: 'Inspection',
        start: '2026-11-09T01:00:00Z',
        end: '2026-11-09T02:00:00Z',
        timezone: 'Asia/Singapore',
        allDay: false,
      },
    ],
  });
  const remove = jest.spyOn(dataService, 'removeCalendarEvent').mockResolvedValue();
  renderCalendar();
  fireEvent.click(await screen.findByText('com_ui_calendar_delete'));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('com_ui_calendar_confirm_delete'));
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith('0f359940-950e-48b1-a59c-00a0cb86e632', 2),
  );
});

it('preserves unchanged event seconds and refreshes after a revision conflict', async () => {
  const event = {
    id: '0f359940-950e-48b1-a59c-00a0cb86e632',
    revision: 1,
    title: 'Inspection',
    start: '2026-11-09T01:00:45Z',
    end: '2026-11-09T01:00:50Z',
    timezone: 'Asia/Singapore',
    allDay: false,
  };
  const read = jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [event] });
  const update = jest.spyOn(dataService, 'updateCalendarEvent').mockRejectedValue({ status: 409 });
  renderCalendar();
  fireEvent.click(await screen.findByText('com_ui_calendar_edit'));
  fireEvent.change(screen.getByLabelText('com_ui_calendar_event_title'), {
    target: { value: 'Updated' },
  });
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      event.id,
      event.revision,
      expect.objectContaining({ start: event.start, end: event.end, timezone: event.timezone }),
    ),
  );
  await screen.findByText('com_ui_calendar_conflict');
  expect(read.mock.calls.length).toBeGreaterThan(1);
});

it('reuses the request ID when a create response is lost and the user retries', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [] });
  const create = jest
    .spyOn(dataService, 'createCalendarEvent')
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({
      id: '0f359940-950e-48b1-a59c-00a0cb86e632',
      revision: 0,
      title: 'Meeting',
      start: '2026-11-09T01:00:00Z',
      end: '2026-11-09T02:00:00Z',
      timezone: 'Asia/Singapore',
      allDay: false,
    });
  renderCalendar();
  await screen.findByText('calendar-view');
  fireEvent.click(screen.getByText('com_ui_calendar_add'));
  fireEvent.change(screen.getByLabelText('com_ui_calendar_event_title'), {
    target: { value: 'Meeting' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_start'), {
    target: { value: '2026-11-09T09:00' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_end'), {
    target: { value: '2026-11-09T10:00' },
  });
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await screen.findByText('com_ui_calendar_save_failed');
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][1]).toBe(create.mock.calls[0][1]);
});

it('restores an unconfirmed creation after leaving the calendar', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [] });
  const create = jest
    .spyOn(dataService, 'createCalendarEvent')
    .mockRejectedValue(new Error('offline'));
  const view = renderCalendar();
  await screen.findByText('calendar-view');
  fireEvent.click(screen.getByText('com_ui_calendar_add'));
  fireEvent.change(screen.getByLabelText('com_ui_calendar_event_title'), {
    target: { value: 'Meeting' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_start'), {
    target: { value: '2026-11-09T09:00' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_end'), {
    target: { value: '2026-11-09T10:00' },
  });
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await screen.findByText('com_ui_calendar_save_failed');
  const firstRequest = create.mock.calls[0][1];
  view.unmount();
  renderCalendar();
  await screen.findByText('calendar-view');
  fireEvent.click(screen.getByText('com_ui_calendar_add'));
  expect(screen.getByLabelText('com_ui_calendar_event_title')).toHaveValue('Meeting');
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][1]).toBe(firstRequest);
});

it('keeps entered text visible if a retried creation conflicts', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [] });
  jest.spyOn(dataService, 'createCalendarEvent').mockRejectedValue({ status: 409 });
  renderCalendar();
  await screen.findByText('calendar-view');
  fireEvent.click(screen.getByText('com_ui_calendar_add'));
  fireEvent.change(screen.getByLabelText('com_ui_calendar_event_title'), {
    target: { value: 'Meeting' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_start'), {
    target: { value: '2026-11-09T09:00' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_calendar_end'), {
    target: { value: '2026-11-09T10:00' },
  });
  fireEvent.click(screen.getByText('com_ui_calendar_save'));
  await screen.findByText('com_ui_calendar_create_conflict');
  expect(screen.getByLabelText('com_ui_calendar_event_title')).toHaveValue('Meeting');
});

it('opens a selected calendar event in the side editor', async () => {
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({
    events: [
      {
        id: 'event-1',
        revision: 0,
        title: 'Meeting',
        start: '2026-11-09T01:00:00Z',
        end: '2026-11-09T02:00:00Z',
        timezone: 'Asia/Singapore',
        allDay: false,
      },
    ],
  });
  renderCalendar();
  fireEvent.click(await screen.findByText('calendar-view'));
  const panel = screen.getByRole('complementary', { name: 'com_ui_calendar_events' });
  expect(panel).toContainElement(screen.getByLabelText('com_ui_calendar_event_title'));
  expect(screen.getByLabelText('com_ui_calendar_event_title')).toHaveValue('Meeting');
});

it('persists a moved event with its current revision', async () => {
  const event = {
    id: 'event-1',
    revision: 2,
    title: 'Meeting',
    start: '2026-11-09T01:00:00Z',
    end: '2026-11-09T02:00:00Z',
    timezone: 'Asia/Singapore',
    allDay: false,
  };
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [event] });
  const update = jest.spyOn(dataService, 'updateCalendarEvent').mockResolvedValue(event);
  renderCalendar();
  fireEvent.click(await screen.findByText('move-event'));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      'event-1',
      2,
      expect.objectContaining({
        start: '2026-11-09T03:00:00.000Z',
        end: '2026-11-09T04:00:00.000Z',
        title: 'Meeting',
      }),
    ),
  );
});

it('reports a failed move without claiming it saved', async () => {
  const event = {
    id: 'event-1',
    revision: 2,
    title: 'Meeting',
    start: '2026-11-09T01:00:00Z',
    end: '2026-11-09T02:00:00Z',
    timezone: 'Asia/Singapore',
    allDay: false,
  };
  jest.spyOn(dataService, 'getCalendarEvents').mockResolvedValue({ events: [event] });
  jest.spyOn(dataService, 'updateCalendarEvent').mockRejectedValue(new Error('offline'));
  renderCalendar();
  fireEvent.click(await screen.findByText('move-event'));
  expect(await screen.findByText('com_ui_calendar_save_failed')).toBeInTheDocument();
});
