import { createHash } from 'node:crypto';
import { createRoundcubeDraftReadTransport } from './draftReadTransport';

const identity = {
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  folder: 'Drafts',
  uid: 7,
  uidValidity: 13,
};
const mime = Buffer.from('Bcc: hidden@example.test\r\n\r\n\x00\xff', 'latin1');
function setup() {
  const session = {
    cookieHeader: jest.fn(() => 'roundcube=owner'),
    updateCookies: jest.fn(),
    verifyIdentity: jest.fn().mockResolvedValue(undefined),
  };
  const issueGrant = jest.fn().mockResolvedValue('a'.repeat(43));
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      new Response('{"token":"syntheticToken123456789"}', {
        headers: { 'content-type': 'application/json' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          mime: mime.toString('base64'),
          sha256: createHash('sha256').update(mime).digest('hex'),
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
  const read = createRoundcubeDraftReadTransport({
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxCookieHeaderBytes: 1024,
    issueGrant,
  });
  return { session, issueGrant, fetch, read };
}
it('verifies the Roundcube principal before issuing a session-bound grant and again after reading exact bytes', async () => {
  const { read, session, issueGrant, fetch } = setup();
  expect((await read(session, identity)).equals(mime)).toBe(true);
  expect(session.verifyIdentity).toHaveBeenCalledTimes(3);
  expect(issueGrant).toHaveBeenCalledWith({ cookie: 'roundcube=owner', identity });
  expect(session.verifyIdentity.mock.invocationCallOrder[1]).toBeLessThan(
    issueGrant.mock.invocationCallOrder[0],
  );
  expect(fetch.mock.calls[1][1].headers).toMatchObject({
    cookie: 'roundcube=owner',
    'x-riverchat-draft-read-grant': 'a'.repeat(43),
  });
});
it('rejects a different Roundcube principal before issuing a grant', async () => {
  const { read, session, issueGrant } = setup();
  session.verifyIdentity.mockRejectedValueOnce(new Error('EMAIL_IDENTITY_MISMATCH'));
  await expect(read(session, identity)).rejects.toThrow('EMAIL_IDENTITY_MISMATCH');
  expect(issueGrant).not.toHaveBeenCalled();
});
it('rejects changed content hashes, stale source, and oversized drafts', async () => {
  for (const [status, payload, expected] of [
    [
      200,
      JSON.stringify({ mime: mime.toString('base64'), sha256: 'a'.repeat(64) }),
      'EMAIL_DRAFT_READ_UNAVAILABLE',
    ],
    [409, '{}', 'EMAIL_DRAFT_CONFLICT'],
    [413, '{}', 'EMAIL_DRAFT_TOO_LARGE'],
  ] as const) {
    const { read, session, fetch } = setup();
    fetch
      .mockReset()
      .mockResolvedValueOnce(
        new Response('{"token":"syntheticToken123456789"}', {
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(payload, { status, headers: { 'content-type': 'application/json' } }),
      );
    await expect(read(session, identity)).rejects.toThrow(expected);
  }
});
it('does not return draft bytes when the principal changes after the read', async () => {
  const { read, session } = setup();
  session.verifyIdentity
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('EMAIL_IDENTITY_MISMATCH'));
  await expect(read(session, identity)).rejects.toThrow('EMAIL_IDENTITY_MISMATCH');
});

it('passes a bounded encrypted scoped grant and rejects an oversized one', async () => {
  const good = setup();
  good.issueGrant.mockResolvedValue('a'.repeat(6144));
  expect((await good.read(good.session, identity)).equals(mime)).toBe(true);
  const bad = setup();
  bad.issueGrant.mockResolvedValue('a'.repeat(6145));
  await expect(bad.read(bad.session, identity)).rejects.toThrow(
    'EMAIL_DRAFT_READ_GRANT_UNAVAILABLE',
  );
  expect(bad.fetch).toHaveBeenCalledTimes(1);
});

it('passes a 1024-byte folder whose JSON encoding exceeds 4096 bytes', async () => {
  const { read, session, fetch } = setup();
  const escapedIdentity = { ...identity, folder: '\u0001'.repeat(1024) };
  const raw = JSON.stringify(escapedIdentity);
  expect(Buffer.byteLength(raw)).toBeGreaterThan(4096);
  expect(Buffer.byteLength(raw)).toBeLessThan(8192);
  await read(session, escapedIdentity);
  expect(fetch.mock.calls[1][1].body).toBe(raw);
});
