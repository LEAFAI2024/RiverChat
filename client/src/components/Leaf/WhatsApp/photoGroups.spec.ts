import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import { groupPhotoMessages } from './photoGroups';

const photo = (id: string, changes: Partial<WhatsAppMessage> = {}): WhatsAppMessage => ({
  id,
  chatId: 'group@g.us',
  senderId: 'sender-A',
  fromMe: false,
  timestamp: new Date(2026, 9, 6, 12).toISOString(),
  media: { type: 'image' },
  ...changes,
});

describe('groupPhotoMessages', () => {
  it('returns no groups for an empty input and keeps a solo photo', () => {
    expect(groupPhotoMessages([])).toEqual([]);
    const message = photo('solo');
    expect(groupPhotoMessages([message])).toEqual([[message]]);
  });

  it('merges using each consecutive gap, including exactly 60 seconds', () => {
    const messages = [0, 60, 120].map((seconds, index) =>
      photo(`source-${index}`, { timestamp: new Date(2026, 9, 6, 12, 0, seconds).toISOString() }),
    );
    expect(groupPhotoMessages(messages)).toEqual([messages]);
  });

  it.each([
    ['different sender', { senderId: 'sender-B' }],
    ['different chat', { chatId: 'other@g.us' }],
    ['different direction', { fromMe: true }],
    ['missing incoming sender', { senderId: undefined }],
    ['empty incoming sender', { senderId: '' }],
    ['blank incoming sender', { senderId: ' ' }],
    ['quoted photo', { replyTo: { messageId: 'original/a' } }],
    ['forwarded photo', { forwarded: true }],
    ['gap over 60 seconds', { timestamp: new Date(2026, 9, 6, 12, 1, 0, 1).toISOString() }],
    ['invalid timestamp', { timestamp: 'invalid' }],
    ['empty timestamp', { timestamp: '' }],
  ] satisfies [string, Partial<WhatsAppMessage>][])('splits at %s', (_name, changes) => {
    const first = photo('first');
    const second = photo('second', changes);
    expect(groupPhotoMessages([first, second])).toEqual([[first], [second]]);
    expect(groupPhotoMessages([second, first])).toEqual([[second], [first]]);
  });

  it('splits at local midnight even with a gap under 60 seconds', () => {
    const first = photo('before', { timestamp: new Date(2026, 9, 6, 23, 59, 50).toISOString() });
    const second = photo('after', { timestamp: new Date(2026, 9, 7, 0, 0, 10).toISOString() });
    expect(groupPhotoMessages([first, second])).toEqual([[first], [second]]);
  });

  it('does not reorder or merge photos with backward timestamps', () => {
    const first = photo('first');
    const second = photo('second', { timestamp: new Date(2026, 9, 6, 11, 59, 59).toISOString() });
    expect(groupPhotoMessages([first, second])).toEqual([[first], [second]]);
    expect(groupPhotoMessages([second, first])).toEqual([[second, first]]);
  });

  it.each(['audio', 'video', 'gif', 'sticker', 'document', 'IMAGE', undefined])(
    'keeps an intervening %s message alone and breaks the photo run',
    (type) => {
      const first = photo('first');
      const middle = photo('middle', { media: type === undefined ? undefined : { type } });
      const last = photo('last');
      expect(groupPhotoMessages([first, middle, middle, last])).toEqual([
        [first],
        [middle],
        [middle],
        [last],
      ]);
    },
  );

  it('does not merge incoming photos when both sender IDs are missing', () => {
    const messages = [
      photo('first', { senderId: undefined }),
      photo('second', { senderId: undefined }),
    ];
    expect(groupPhotoMessages(messages)).toEqual(messages.map((message) => [message]));
  });

  it('allows missing sender IDs for outgoing photos but splits known different senders', () => {
    const messages = [
      photo('first', { fromMe: true, senderId: undefined }),
      photo('second', { fromMe: true, senderId: undefined }),
      photo('third', { fromMe: true }),
      photo('fourth', { fromMe: true, senderId: 'sender-B' }),
    ];
    expect(groupPhotoMessages(messages)).toEqual([messages.slice(0, 3), [messages[3]]]);
  });

  it('preserves source IDs, order, object identity, captions, and input without an album ID', () => {
    const first = Object.freeze(
      photo('source/a', { media: { type: 'image', caption: '<b>literal</b>' } }),
    );
    const second = Object.freeze(photo('source/b'));
    const items = [first, second];
    Object.freeze(items);
    const groups = groupPhotoMessages(items);
    expect(groups.flat().map((message) => message.id)).toEqual(['source/a', 'source/b']);
    expect(groups[0][0]).toBe(first);
    expect(groups[0][1]).toBe(second);
    expect(groups[0][0].media?.caption).toBe('<b>literal</b>');
    expect(items).toEqual([first, second]);
    expect(groups[0][0]).not.toHaveProperty('albumId');
    expect(groups[0][1]).not.toHaveProperty('albumId');
  });
});
