import { buildPrivateDraftMime, PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

const draft = {
  from: 'owner@example.test',
  to: ['recipient@example.test'],
  cc: [],
  subject: '郵件草稿'.repeat(30),
  text: '中文內容\nsecond line',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
};

it('encodes Unicode without splitting codepoints or exceeding encoded-word limits', () => {
  const mime = buildPrivateDraftMime(draft).toString('utf8');
  const [headers, body] = mime.split('\r\n\r\n');
  const subject = headers.match(/Subject: ([\s\S]*?)\r\nMessage-ID:/)?.[1];
  const words = subject?.split('\r\n ');
  expect(words?.every((word) => word.length <= 75)).toBe(true);
  expect(
    words?.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join(''),
  ).toBe(draft.subject);
  expect(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe(draft.text);
});

it.each([
  { ...draft, from: 'owner@example.test\r\nBcc: other@example.test' },
  { ...draft, subject: 'subject\r\nBcc: other@example.test' },
  { ...draft, operationId: 'bad\r\nheader' },
])('rejects header injection before producing a message', (input) => {
  expect(() => buildPrivateDraftMime(input)).toThrow('EMAIL_DRAFT_INVALID');
});

it('folds long recipient lists without exceeding the email line length limit', () => {
  const addresses = Array.from(
    { length: 20 },
    (_, index) => `user${index}@${'a'.repeat(60)}.${'b'.repeat(60)}.example.test`,
  );
  const mime = buildPrivateDraftMime({ ...draft, to: addresses, cc: addresses }).toString('utf8');
  const headers = mime.split('\r\n\r\n')[0];
  expect(headers.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 998)).toBe(true);
  expect(headers.match(/\r\n /g)?.length).toBeGreaterThanOrEqual(38);
});

it('fits maximum permitted text, recipients and non-ASCII subject within the transport limit', () => {
  const address = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
  const mime = buildPrivateDraftMime({
    ...draft,
    from: address,
    to: Array(20).fill(address),
    cc: Array(20).fill(address),
    subject: '界'.repeat(998),
    text: 'x'.repeat(65536),
  });
  expect(mime.length).toBeGreaterThan(100_000);
  expect(mime.length).toBeLessThanOrEqual(PRIVATE_DRAFT_MIME_MAX_BYTES);
});

it('encodes authorized binary attachments and Unicode filenames as multipart MIME', () => {
  const mime = buildPrivateDraftMime({
    ...draft,
    attachments: [
      {
        filename: '報價單.pdf',
        contentType: 'application/pdf',
        content: Buffer.from([0, 1, 254, 255]),
      },
      { filename: "photo's.png", contentType: 'image/png', content: Buffer.from('synthetic') },
    ],
  }).toString('utf8');
  const boundary = `leaf-draft-${draft.operationId}`;
  expect(mime).toContain(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  expect(mime).toContain("filename*=UTF-8''%E5%A0%B1%E5%83%B9%E5%96%AE.pdf");
  expect(mime).toContain("filename*=UTF-8''photo%27s.png");
  const parts = mime.split(`--${boundary}`);
  const first = parts[2].split('\r\n\r\n')[1].trim().replace(/\r\n/g, '');
  expect(Buffer.from(first, 'base64')).toEqual(Buffer.from([0, 1, 254, 255]));
  expect(parts[parts.length - 1]).toBe('--\r\n');
  expect(mime.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 998)).toBe(true);
});

it.each([
  { filename: '../file', contentType: 'text/plain', content: Buffer.from('x') },
  { filename: 'x\r\nBcc: leak', contentType: 'text/plain', content: Buffer.from('x') },
  { filename: 'x', contentType: 'text/plain\r\nBcc: leak', content: Buffer.from('x') },
  { filename: 'x', contentType: 'text/plain', content: Buffer.alloc(PRIVATE_DRAFT_MIME_MAX_BYTES) },
])('rejects invalid or oversized attachment without producing a MIME draft', (attachment) => {
  expect(() => buildPrivateDraftMime({ ...draft, attachments: [attachment] })).toThrow(
    'EMAIL_DRAFT_INVALID',
  );
});

it('preserves valid emoji and refuses malformed UTF-16 instead of changing content', () => {
  const mime = buildPrivateDraftMime({ ...draft, subject: 'Hello 😀', text: '中文 😀' });
  expect(mime.toString('utf8')).toContain(Buffer.from('中文 😀').toString('base64'));
  expect(() => buildPrivateDraftMime({ ...draft, text: '\uD800' })).toThrow('EMAIL_DRAFT_INVALID');
  expect(() => buildPrivateDraftMime({ ...draft, subject: '\uDC00' })).toThrow(
    'EMAIL_DRAFT_INVALID',
  );
  expect(() =>
    buildPrivateDraftMime({
      ...draft,
      attachments: [{ filename: '😀.png', contentType: 'image/png', content: Buffer.alloc(0) }],
    }),
  ).not.toThrow();
  expect(() =>
    buildPrivateDraftMime({
      ...draft,
      attachments: [{ filename: '\uD800.png', contentType: 'image/png', content: Buffer.alloc(0) }],
    }),
  ).toThrow('EMAIL_DRAFT_INVALID');
});
