import { createHash } from 'node:crypto';
import { buildPrivateEmailSendMime } from './sendMime';

const bytes = Buffer.from('synthetic attachment');
const attachment = {
  fileId: 'file',
  version: 'v1',
  filename: '報價.pdf',
  contentType: 'application/pdf',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
};
const content = {
  tenantId: 'tenant',
  userId: 'user',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test', 'secret@example.test'],
  action: 'reply',
  sourceMessage: { folder: 'INBOX', uid: 4, uidValidity: 5 },
  from: 'owner@example.test',
  to: ['to@example.test'],
  cc: [],
  bcc: ['secret@example.test'],
  subject: '報價',
  text: '中文內容',
  attachments: [attachment],
};
const options = {
  operationId: '3a95cbdb-82ce-4b12-a763-1b9f7cb2066b',
  sourceMessageId: '<original@example.test>',
  files: [{ fileId: 'file', version: 'v1', bytes }],
  maxBytes: 100_000,
};

it('builds stable MIME from approved content and excludes Bcc headers', () => {
  const mime = buildPrivateEmailSendMime(content, options);
  expect(buildPrivateEmailSendMime(content, options)).toEqual(mime);
  const text = mime.toString('utf8');
  expect(text).toContain('In-Reply-To: <original@example.test>');
  expect(text).not.toContain('secret@example.test');
  expect(text).toContain(Buffer.from(content.text).toString('base64'));
  expect(text).toContain(bytes.toString('base64'));
  expect(text).toContain("filename*=UTF-8''%E5%A0%B1%E5%83%B9.pdf");
});

it('folds long international subjects and preserves emoji', () => {
  const subject = '節日快樂😀'.repeat(30);
  const mime = buildPrivateEmailSendMime({ ...content, subject, text: '😀' }, options).toString(
    'utf8',
  );
  const encodedSubject = mime.match(/^Subject: (.+(?:\r\n .+)*)/m)?.[1];
  expect(encodedSubject).toBeDefined();
  const words = encodedSubject?.match(/=\?UTF-8\?B\?([^?]+)\?=/g) ?? [];
  expect(words.length).toBeGreaterThan(1);
  expect(
    words.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join(''),
  ).toBe(subject);
  expect(mime).toContain(Buffer.from('😀').toString('base64'));
  expect(() => buildPrivateEmailSendMime({ ...content, text: '\uD800' }, options)).toThrow(
    'EMAIL_SEND_MIME_INVALID',
  );
});

it('rejects changed files, unsafe headers, missing threading identity and oversize messages', () => {
  for (const invalid of [
    { ...options, files: [{ ...options.files[0], bytes: Buffer.from('different') }] },
    { ...options, files: [] },
    { ...options, sourceMessageId: '<x@example.test>\r\nBcc: attacker@example.test' },
    { ...options, sourceMessageId: undefined },
    { ...options, maxBytes: 10 },
  ])
    expect(() => buildPrivateEmailSendMime(content, invalid)).toThrow('EMAIL_SEND_MIME_INVALID');
  expect(() =>
    buildPrivateEmailSendMime(
      { ...content, attachments: [{ ...attachment, filename: '../x' }] },
      options,
    ),
  ).toThrow('EMAIL_SEND_MIME_INVALID');
});
