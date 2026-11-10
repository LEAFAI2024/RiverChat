import axios from 'axios';
import { createCalendarEvent, getCalendarEvents, updateCalendarEvent } from './data-service';

const event = {
  id: '0f359940-950e-48b1-a59c-00a0cb86e632',
  revision: 0,
  title: 'Meeting',
  start: '2026-11-09T01:00:00Z',
  end: '2026-11-09T02:00:00Z',
  timezone: 'Asia/Singapore',
  allDay: false,
};
const { id, revision, ...input } = event;
afterEach(() => jest.restoreAllMocks());

it('reads and writes events through the calendar endpoint', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { events: [event] } });
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: event });
  expect(await getCalendarEvents(input.start, input.end)).toEqual({
    events: [event],
  });
  expect(get).toHaveBeenCalledWith(expect.stringContaining('/api/calendar?'), {});
  await createCalendarEvent(input, id);
  expect(post).toHaveBeenCalledWith(
    '/api/calendar',
    JSON.stringify({ requestId: id, event: input }),
    expect.anything(),
  );
});

it('rejects invalid intervals and mismatched update responses', async () => {
  await expect(createCalendarEvent({ ...input, end: input.start }, id)).rejects.toThrow();
  jest.spyOn(axios, 'patch').mockResolvedValue({
    data: { status: 'updated', record: { ...event, id: '38cd1097-7849-4e9e-a115-39d6eeef8e5a' } },
  });
  await expect(updateCalendarEvent(id, revision, input)).rejects.toThrow(
    'CALENDAR_RESPONSE_MISMATCH',
  );
});
