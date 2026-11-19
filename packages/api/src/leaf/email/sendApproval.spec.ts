import { digestPrivateEmailCrsProposal, digestPrivateEmailSendApproval } from './sendApproval';

const message = {
  tenantId: 'tenant',
  userId: 'user',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['recipient@example.test'],
  action: 'reply',
  sourceMessage: { folder: 'INBOX', uid: 4, uidValidity: 5 },
  from: 'owner@example.test',
  to: ['recipient@example.test'],
  cc: [],
  bcc: [],
  subject: 'Quotation',
  text: 'Synthetic message',
  attachments: [
    {
      fileId: 'file',
      version: 'v1',
      filename: 'quote.pdf',
      contentType: 'application/pdf',
      sha256: 'a'.repeat(64),
      size: 3,
    },
  ],
};
const mime = Buffer.from('Synthetic prepared MIME');

it('binds approval to recipient, content, source, attachment and owner scope', () => {
  const digest = digestPrivateEmailSendApproval(message, mime);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(digestPrivateEmailSendApproval({ ...message }, mime)).toBe(digest);
  expect(digestPrivateEmailSendApproval(message, Buffer.from('Changed MIME'))).not.toBe(digest);
  for (const modified of [
    { ...message, to: ['other@example.test'], envelopeRecipients: ['other@example.test'] },
    { ...message, text: 'changed' },
    { ...message, subject: 'changed' },
    { ...message, mailboxRevision: 2 },
    { ...message, projectId: 'other' },
    { ...message, sourceMessage: { ...message.sourceMessage, uid: 8 } },
    { ...message, attachments: [{ ...message.attachments[0], sha256: 'b'.repeat(64) }] },
    { ...message, attachments: [{ ...message.attachments[0], filename: 'other.pdf' }] },
  ])
    expect(digestPrivateEmailSendApproval(modified, mime)).not.toBe(digest);
});

it('uses a stable CRS proposal digest for identical content across separate generated MIME files', () => {
  const first = digestPrivateEmailCrsProposal(message);
  const retry = digestPrivateEmailCrsProposal({ ...message });
  expect(retry).toBe(first);
  expect(digestPrivateEmailCrsProposal({ ...message, text: 'Changed proposal' })).not.toBe(first);
  expect(digestPrivateEmailCrsProposal({ ...message, attachments: [] })).not.toBe(first);
});

it('rejects missing scope, invalid source and unverifiable attachment evidence', () => {
  for (const invalid of [
    { ...message, projectId: '' },
    { ...message, sourceMessage: undefined },
    { ...message, attachments: [{ ...message.attachments[0], sha256: '' }] },
    { ...message, attachments: [message.attachments[0], message.attachments[0]] },
    { ...message, to: [] },
    { ...message, envelopeRecipients: ['other@example.test'] },
    { ...message, envelopeFrom: 'other@example.test' },
  ])
    expect(() => digestPrivateEmailSendApproval(invalid, mime)).toThrow();
  expect(() => digestPrivateEmailSendApproval(message, Buffer.alloc(0))).toThrow(
    'EMAIL_SEND_MIME_INVALID',
  );
});
