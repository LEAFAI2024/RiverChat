import { privateEmailReadSchema, privateEmailResponses, privateEmailSourceResponse } from './input';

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
  const result = { messages: [message], truncated: false };
  expect(privateEmailResponses.search.safeParse(result).success).toBe(true);
  expect(
    privateEmailResponses.search.safeParse({
      ...result,
      messages: [{ ...message, uid: '4294967296' }],
    }).success,
  ).toBe(false);
});
