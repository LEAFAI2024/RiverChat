import { getMessagesByConvoId, listMessages } from './data-service';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));

const get = jest.mocked(request.get);

beforeEach(() => jest.resetAllMocks());

it('requests a bounded conversation page and carries the returned cursor into the next read', async () => {
  get.mockResolvedValueOnce({ messages: [{ messageId: 'latest' }], nextCursor: 'v1.cursor' });
  get.mockResolvedValueOnce({ messages: [{ messageId: 'older' }], nextCursor: null });

  const first = await listMessages({ conversationId: 'convo/one', pageSize: 40 });
  const second = await listMessages({
    conversationId: 'convo/one',
    pageSize: 20,
    cursor: first.nextCursor,
  });

  expect(first.messages).toEqual([{ messageId: 'latest' }]);
  expect(second.messages).toEqual([{ messageId: 'older' }]);
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/messages?conversationId=convo%2Fone&pageSize=40',
    '/api/messages?conversationId=convo%2Fone&pageSize=20&cursor=v1.cursor',
  ]);
});

it('propagates a failed page read without returning a previous page as success', async () => {
  const failure = new Error('page unavailable');
  get.mockRejectedValue(failure);
  await expect(listMessages({ conversationId: 'convo', pageSize: 40 })).rejects.toBe(failure);
  expect(get).toHaveBeenCalledTimes(1);
});

it('requests bounded tool-call previews for paged chat reads', async () => {
  get.mockResolvedValue({ messages: [], nextCursor: null });
  await listMessages({ conversationId: 'convo/one', pageSize: 40 }, { toolPreviews: true });
  expect(get).toHaveBeenCalledWith(
    '/api/messages?conversationId=convo%2Fone&pageSize=40&toolPreviews=1',
  );
});

it('keeps the existing full-conversation caller on its original endpoint', async () => {
  get.mockResolvedValue([]);
  await getMessagesByConvoId('convo');
  expect(get).toHaveBeenCalledWith('/api/messages/convo');
});
