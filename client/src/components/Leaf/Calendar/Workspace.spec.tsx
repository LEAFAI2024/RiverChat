import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Workspace from './Workspace';

jest.mock('./View', () => () => <div>{'calendar-view'}</div>);
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'owner' } }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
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
