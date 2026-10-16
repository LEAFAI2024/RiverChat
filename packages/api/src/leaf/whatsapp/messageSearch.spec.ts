import { Pool } from 'pg';
import type { WhatsAppMessageQuery } from 'librechat-data-provider';
import { normalizeWhatsAppMessageQuery, WhatsAppStore } from './store';

describe('WhatsApp message query validation', () => {
  const invalid = (input: object): WhatsAppMessageQuery => JSON.parse(JSON.stringify(input));

  test('normalizes optional filters without changing literal inner whitespace or microseconds', () => {
    expect(normalizeWhatsAppMessageQuery()).toEqual({});
    expect(normalizeWhatsAppMessageQuery({ search: ' \t ', type: 'all' })).toEqual({});
    expect(
      normalizeWhatsAppMessageQuery({
        search: '  中文  A_%  ',
        type: 'document',
        senderId: ' sender@lid ',
        after: '2026-10-07T08:00:00.123456+08:00',
        before: '2026-10-07T00:00:00.123457Z',
      }),
    ).toEqual({
      search: '中文  A_%',
      type: 'document',
      senderId: 'sender@lid',
      after: '2026-10-07T00:00:00.123456Z',
      before: '2026-10-07T00:00:00.123457Z',
    });
    expect(normalizeWhatsAppMessageQuery({ after: '2026-10-07T00:00:00.1Z' }).after).toBe(
      '2026-10-07T00:00:00.100000Z',
    );
  });

  test.each([
    { unexpected: 'value' },
    { search: null },
    { search: ['a'] },
    { search: 'x'.repeat(257) },
    { search: '中文\0' },
    { type: '' },
    { type: 'photo' },
    { type: ['image'] },
    { senderId: '' },
    { senderId: '  ' },
    { senderId: null },
    { senderId: 'a'.repeat(513) },
    { senderId: 'a\0b' },
    { after: '' },
    { after: '2026-10-07' },
    { after: '2026-10-07T00:00:00' },
    { after: '2026-10-07T00:00:00+0800' },
    { after: '2026-02-30T00:00:00Z' },
    { after: '2026-10-07T24:00:00Z' },
    { after: '2026-10-07T00:00:00+24:00' },
    { before: '2026-10-07T00:00:00+08:60' },
    { after: '2026-10-07T00:00:00.1234567Z' },
    { before: null },
    { after: '2026-10-07T08:00:00+08:00', before: '2026-10-07T00:00:00Z' },
    { after: '2026-10-07T00:00:00.123457Z', before: '2026-10-07T00:00:00.123456Z' },
  ])('fails closed for malformed or ambiguous query %j', (input) => {
    expect(() => normalizeWhatsAppMessageQuery(invalid(input))).toThrow(
      'WHATSAPP_MESSAGE_QUERY_INVALID',
    );
  });

  test('rejects invalid direct store queries before a database connection', async () => {
    const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
    try {
      await expect(
        new WhatsAppStore(pool).messages(
          { tenantId: 'validation', riverUserId: 'validation' },
          'account',
          'chat',
          undefined,
          invalid({ type: 'unknown' }),
        ),
      ).rejects.toMatchObject({ code: 'WHATSAPP_MESSAGE_QUERY_INVALID' });
    } finally {
      await pool.end();
    }
  });
});
