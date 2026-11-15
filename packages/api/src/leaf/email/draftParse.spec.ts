import { parsePrivateDraftMime } from './draftParse';
import { buildPrivateDraftMime } from './draftMime';

const input = {
  from: 'owner@example.test',
  to: ['person@example.test'],
  cc: ['copy@example.test'],
  subject: '報價'.repeat(50),
  text: 'First line\nSecond line',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
};

test('preserves all attachment bytes and editable fields from a generated draft', () => {
  const attachments = [
    { filename: '報價.pdf', contentType: 'application/pdf', content: Buffer.from([0, 254, 255]) },
    { filename: 'other.txt', contentType: 'text/plain', content: Buffer.from('hello') },
  ];
  expect(parsePrivateDraftMime(buildPrivateDraftMime({ ...input, attachments }))).toEqual({
    ...input,
    attachments,
  });
});

test('parses a plain draft without inventing attachment data', () => {
  expect(parsePrivateDraftMime(buildPrivateDraftMime(input))).toEqual({
    ...input,
    attachments: [],
  });
});

test('rejects hidden recipients and unrecognized or incomplete MIME rather than dropping content', () => {
  const original = buildPrivateDraftMime(input).toString('utf8');
  expect(
    parsePrivateDraftMime(Buffer.from(original.replace('Cc:', 'Bcc: hidden@example.test\r\nCc:'))),
  ).toBeUndefined();
  expect(
    parsePrivateDraftMime(Buffer.from(original.replace('text/plain; charset=utf-8', 'text/html'))),
  ).toBeUndefined();
  expect(parsePrivateDraftMime(Buffer.from(original + '!'))).toBeUndefined();
});
