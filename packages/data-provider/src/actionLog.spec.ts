import axios from 'axios';
import { getActionLog } from './actionLog';

afterEach(() => jest.restoreAllMocks());

it('encodes the opaque cursor and passes cancellation to the HTTP boundary', async () => {
  const signal = new AbortController().signal;
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [], nextCursor: 'next' } });
  await expect(getActionLog('cursor/+&?', signal)).resolves.toEqual({
    items: [],
    nextCursor: 'next',
  });
  expect(get).toHaveBeenCalledWith('/api/auth/leaf/actions?cursor=cursor%2F%2B%26%3F', { signal });
});

it('rejects malformed server data with a safe code', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [{ content: 'private source text' }] } });
  await expect(getActionLog()).rejects.toThrow('ACTION_LOG_RESPONSE_INVALID');
});

it('keeps a failed HTTP request as a failure instead of an empty action list', async () => {
  const failure = new Error('request failed');
  jest.spyOn(axios, 'get').mockRejectedValue(failure);
  await expect(getActionLog()).rejects.toBe(failure);
});

