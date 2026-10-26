import type { TMessage } from 'librechat-data-provider';
import { messageCursor } from '../cursor';
import 'test/encoding';

describe('messageCursor', () => {
  it.each([1, -1] as const)('retains milliseconds and UTF-8 identity for order %s', (order) => {
    const row = {
      messageId: '訊息-123',
      createdAt: '2026-10-26T01:02:03.456Z',
    } as TMessage;
    const cursor = messageCursor(row, order);
    expect(cursor).not.toBeNull();
    expect(JSON.parse(Buffer.from(cursor!.slice(3), 'base64url').toString('utf8'))).toEqual({
      field: 'createdAt',
      order,
      value: row.createdAt,
      id: row.messageId,
    });
  });

  it.each([
    { messageId: 'pending_' },
    { messageId: 'pending_', createdAt: '2026-10-26T01:02:03.456Z' },
    { messageId: 'persisted', createdAt: 'invalid' },
    { createdAt: '2026-10-26T01:02:03.456Z' },
    { messageId: 'x'.repeat(513), createdAt: '2026-10-26T01:02:03.456Z' },
    { messageId: '訊'.repeat(512), createdAt: '2026-10-26T01:02:03.456Z' },
  ])('does not invent a boundary for an unpersisted or invalid row: %j', (row) => {
    expect(messageCursor(row as TMessage, -1)).toBeNull();
  });
});
