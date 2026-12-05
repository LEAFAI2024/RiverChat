import { privateEmailReadSchema, privateEmailResponses, privateEmailSourceResponse } from './input';

it('accepts a bounded unique batch with an explicit excerpt limit', () => {
  const input = {
    operation: 'read_many',
    folder: 'INBOX',
    uids: ['1', '2'],
    bodyMaxBytes: 2048,
    uidValidity: '12',
  };
  expect(privateEmailReadSchema.parse(input)).toEqual(input);
});

it.each([
  { uids: [] },
  { uids: ['1', '1'] },
  { uids: ['0'] },
  { uids: ['1'], uid: '1' },
  { uids: ['1'], bodyMaxBytes: 0 },
  { uids: ['1'], bodyMaxBytes: 16385 },
  { uids: ['1'], query: 'x' },
  { uids: ['1'], since: '2026-11-02' },
  { uids: Array.from({ length: 51 }, (_, i) => String(i + 1)) },
])('rejects malformed or ambiguous batches: %j', (fields) => {
  expect(
    privateEmailReadSchema.safeParse({
      operation: 'read_many',
      folder: 'INBOX',
      uidValidity: '12',
      ...fields,
    }).success,
  ).toBe(false);
});

it('requires the search UID epoch before reading a batch', () => {
  expect(
    privateEmailReadSchema.safeParse({ operation: 'read_many', folder: 'INBOX', uids: ['1'] })
      .success,
  ).toBe(false);
});

it.each([
  { since: '2026-11-02', before: '2026-11-09' },
  { since: '2026-11-02' },
  { before: '2026-11-09' },
  { since: '2024-02-29', query: '合約' },
])('accepts calendar search without requiring a keyword: %j', (filters) => {
  const input = { operation: 'search', folder: 'INBOX', ...filters };
  expect(privateEmailReadSchema.parse(input)).toEqual(input);
});

it.each([
  {},
  { since: '2026-02-29' },
  { since: '2026-13-01' },
  { since: '2026-11-02 BEFORE 2026-11-09' },
  { since: '2026-11-09', before: '2026-11-02' },
  { since: '2026-11-09', before: '2026-11-09' },
  { before: null },
  { since: '2026-11-02', query: '' },
  { since: '2026-11-02', unknownFilter: true },
])('rejects invalid calendar search: %j', (filters) => {
  expect(
    privateEmailReadSchema.safeParse({ operation: 'search', folder: 'INBOX', ...filters }).success,
  ).toBe(false);
});

it.each(['list', 'read', 'folders'])(
  'does not allow dates to change the %s contract',
  (operation) => {
    expect(
      privateEmailReadSchema.safeParse({
        operation,
        folder: 'INBOX',
        uid: '1',
        since: '2026-11-02',
      }).success,
    ).toBe(false);
  },
);

it('accepts a valid IMAP UID and rejects values outside the protocol range', () => {
  expect(
    privateEmailReadSchema.safeParse({ operation: 'read', folder: 'INBOX', uid: '4294967295' })
      .success,
  ).toBe(true);
  for (const uid of ['0', '4294967296', '9999999999', '-1', '01']) {
    expect(
      privateEmailReadSchema.safeParse({ operation: 'read', folder: 'INBOX', uid }).success,
    ).toBe(false);
  }
});

it('accepts an authenticated reply Message-ID and rejects header injection or malformed identifiers', () => {
  const source = {
    message: {
      uid: '1',
      subject: 'Reply source',
      from: 'source@example.test',
      to: 'owner@example.test',
      cc: '',
      date: '',
      size: null,
      flags: [],
    },
    body: 'Synthetic source',
    bodyTruncated: false,
    bodyUnavailable: false,
    attachments: [],
    attachmentsTruncated: false,
    uidValidity: '2',
  };
  expect(
    privateEmailSourceResponse.safeParse({ ...source, messageId: '<source@example.test>' }).success,
  ).toBe(true);
  expect(privateEmailSourceResponse.safeParse(source).success).toBe(true);
  for (const messageId of [
    'source@example.test',
    '<source@example.test>\r\nBcc: other@example.test',
    '<>',
  ])
    expect(privateEmailSourceResponse.safeParse({ ...source, messageId }).success).toBe(false);
});

it('accepts the compact Roundcube batch payload and rejects malformed variants', () => {
  const message = { uid: '21', subject: 'Fixture', from: '', date: '' };
  const entry = {
    message,
    body: 'Synthetic batch body',
    bodyTruncated: false,
    bodyUnavailable: false,
    attachmentsOmitted: true,
  };
  const result = { messages: [entry], uidValidity: '42' };

  expect(privateEmailResponses.read_many.parse(result)).toEqual(result);
  expect(privateEmailResponses.read.safeParse(entry).success).toBe(false);
  for (const malformed of [
    { ...entry, attachmentsOmitted: false },
    { ...entry, attachmentsOmitted: undefined },
    { ...entry, attachments: [] },
    { ...entry, message: { ...message, uid: '4294967296' } },
    { ...entry, message: { ...message, cc: '' } },
  ]) {
    expect(
      privateEmailResponses.read_many.safeParse({ ...result, messages: [malformed] }).success,
    ).toBe(false);
  }
  expect(privateEmailResponses.read_many.safeParse({ ...result, uidValidity: '0' }).success).toBe(
    false,
  );
});

it('rejects provider message identifiers outside the IMAP range', () => {
  const message = {
    uid: '4294967295',
    subject: '',
    from: '',
    to: '',
    cc: '',
    date: '',
    size: null,
    flags: [],
  };
  const result = { messages: [message], truncated: false, uidValidity: '12' };
  expect(privateEmailResponses.search.safeParse(result).success).toBe(true);
  expect(
    privateEmailResponses.search.safeParse({
      ...result,
      messages: [{ ...message, uid: '4294967296' }],
    }).success,
  ).toBe(false);
});
