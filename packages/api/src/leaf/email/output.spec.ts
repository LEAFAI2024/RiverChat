import { createHash } from 'node:crypto';
import { privateEmailEnvelope } from './output';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  surface: 'human' as const,
  projectId: null,
};
const source = {
  classification: 'private_personal' as const,
  tenantId: 'tenant',
  ownerUserId: 'owner',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
};
const message = {
  uid: '12',
  subject: 'subject',
  from: 'sender',
  to: 'owner',
  cc: '',
  date: '2026-01-01',
  size: 4,
  flags: [],
};
const value = {
  message,
  body: 'body',
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
  attachmentsTruncated: false,
};

it('records the exact validated response hash and requested message reference', () => {
  const result = privateEmailEnvelope(
    actor,
    'mailbox',
    { operation: 'read', folder: 'INBOX', uid: '12' },
    { ok: true, source, value },
  );
  expect(result?.source).toMatchObject({
    classification: 'private_personal',
    folder: 'INBOX',
    messageUid: '12',
    responseSha256: createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  });
});

it('rejects a mismatched message or a foreign owner in the returned provenance', () => {
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { operation: 'read', folder: 'INBOX', uid: '13' },
      { ok: true, source, value },
    ),
  ).toBeNull();
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { operation: 'folders' },
      { ok: true, source: { ...source, ownerUserId: 'other' }, value: { folders: [] } },
    ),
  ).toBeNull();
});

it('does not copy unexpected provider fields into provenance', () => {
  const sourceWithExtra = { ...source, credential: 'sensitive' };
  const result = privateEmailEnvelope(
    actor,
    'mailbox',
    { operation: 'folders' },
    { ok: true, source: sourceWithExtra, value: { folders: [] } },
  );
  expect(JSON.stringify(result)).not.toContain('sensitive');
});
