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
const batchValue = {
  message: { uid: '12', subject: 'subject', from: 'sender', date: '2026-01-01' },
  body: 'body',
  bodyTruncated: false,
  bodyUnavailable: false,
  attachmentsOmitted: true as const,
};

it('binds every batch result to exactly the requested UID order and excerpt limit', () => {
  const input = {
    operation: 'read_many' as const,
    folder: 'INBOX',
    uids: ['12', '13'],
    bodyMaxBytes: 4,
    uidValidity: '12',
  };
  const messages = [batchValue, { ...batchValue, message: { ...batchValue.message, uid: '13' } }];
  const envelope = privateEmailEnvelope(actor, 'mailbox', input, {
    ok: true,
    source,
    value: { messages, uidValidity: '12' },
  });
  expect(envelope?.source).toMatchObject({ folder: 'INBOX', messageUids: ['12', '13'] });
  for (const invalid of [
    messages.slice(0, 1),
    [...messages].reverse(),
    [messages[0], { ...messages[1], body: 'longer' }],
  ]) {
    expect(
      privateEmailEnvelope(actor, 'mailbox', input, {
        ok: true,
        source,
        value: { messages: invalid, uidValidity: '12' },
      }),
    ).toBeNull();
  }
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { ...input, uidValidity: '13' },
      {
        ok: true,
        source,
        value: { messages, uidValidity: '12' },
      },
    ),
  ).toBeNull();
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { ...input, uidValidity: undefined },
      {
        ok: true,
        source,
        value: { messages, uidValidity: '12' },
      },
    ),
  ).toBeNull();
});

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

it('rejects a single read when the folder epoch differs from the searched epoch', () => {
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { operation: 'read', folder: 'INBOX', uid: '12', uidValidity: '13' },
      { ok: true, source, value: { ...value, uidValidity: '12' } },
    ),
  ).toBeNull();
  expect(
    privateEmailEnvelope(
      actor,
      'mailbox',
      { operation: 'read', folder: 'INBOX', uid: '12', uidValidity: '12' },
      { ok: true, source, value: { ...value, uidValidity: '12' } },
    )?.source,
  ).toMatchObject({ uidValidity: '12', messageUid: '12' });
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

it.each([0, 1, 50])('counts exactly the %s validated returned search rows', (count) => {
  for (const truncated of [true, false]) {
    const data = {
      messages: Array.from({ length: count }, (_, index) => ({
        ...message,
        uid: String(index + 1),
      })),
      truncated,
    };
    const result = privateEmailEnvelope(
      actor,
      'mailbox',
      { operation: 'search', folder: 'INBOX', query: '中文' },
      { ok: true, source, value: data },
    );
    expect(result?.searchSummary).toEqual({ returnedCount: count, hasMore: truncated });
    expect(result?.data).toEqual(data);
    expect(result?.source.responseSha256).toBe(
      createHash('sha256').update(JSON.stringify(data)).digest('hex'),
    );
    expect(result?.searchSummary).not.toHaveProperty('total');
  }
});

it('does not use a provider-supplied count or emit a summary for an invalid search payload', () => {
  for (const data of [
    { messages: [message], truncated: true, returnedCount: 44 },
    { messages: [message], truncated: 'false' },
    { messages: [{ ...message, uid: '' }], truncated: false },
  ]) {
    expect(
      privateEmailEnvelope(
        actor,
        'mailbox',
        { operation: 'search', folder: 'INBOX', query: '中文' },
        { ok: true, source, value: data },
      ),
    ).toBeNull();
  }
});
