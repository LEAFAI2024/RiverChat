import { createRoundcubeDraftTransport } from './draftTransport';

const token = 'syntheticToken123456789';
const reservation = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attemptId: 'b63eddac-25cd-4246-8752-28617b02eff9',
  digest: 'a'.repeat(64),
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fixture() {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(json({ token }))
    .mockResolvedValueOnce(json({ uid: 7, uidValidity: 42 }));
  const issueGrant = jest.fn().mockResolvedValue('a'.repeat(44));
  const transport = createRoundcubeDraftTransport({
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxCookieHeaderBytes: 1024,
    issueGrant,
  });
  const session = {
    cookieHeader: () => 'roundcube_sessid=synthetic',
    updateCookies: jest.fn(),
    verifyIdentity: jest.fn().mockResolvedValue(undefined),
  };
  return { fetch, session, transport, issueGrant };
}

it('rechecks authorization immediately before the single create request', async () => {
  const { fetch, session, transport, issueGrant } = fixture();
  const authorize = jest.fn(async () => {
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  await expect(
    transport(session, { mime: Buffer.from('synthetic draft'), reservation }, authorize),
  ).resolves.toEqual({ value: { uid: 7, uidValidity: 42 }, setCookies: [] });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].searchParams.get('_action')).toBe('plugin.riverchat_draft_create');
  expect(fetch.mock.calls[1][1].headers['x-riverchat-draft-grant']).toBe('a'.repeat(44));
  expect(issueGrant).toHaveBeenCalledWith({
    reservation,
    mime: Buffer.from('synthetic draft'),
    cookie: 'roundcube_sessid=synthetic',
    operation: 'create',
  });
  expect(authorize).toHaveBeenCalledTimes(1);
});

it.each([119998, 119999, 120000])(
  'serializes a %i byte MIME with the bounded JSON contract',
  async (size) => {
    const { fetch, session, transport } = fixture();
    const mime = Buffer.alloc(size, 0xfb);
    await transport(session, { mime, reservation }, async () => {});
    const body = fetch.mock.calls[1][1].body as string;
    expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(160064);
    expect(body).toContain('+');
    expect(body).toContain('/');
    expect(Buffer.from(JSON.parse(body).mime, 'base64')).toEqual(mime);
    expect(JSON.parse(body).mime).toBe(mime.toString('base64'));
  },
);

it('refuses to create a transport without a grant issuer', () => {
  expect(() =>
    createRoundcubeDraftTransport({
      baseUrl: 'https://roundcube.example.test/',
      fetch: jest.fn(),
      maxCookieHeaderBytes: 1024,
      issueGrant: undefined as never,
    }),
  ).toThrow('EMAIL_DRAFT_CONFIGURATION_INVALID');
});

it('does not send a write when the grant issuer fails', async () => {
  const fetch = jest.fn().mockResolvedValueOnce(json({ token }));
  const transport = createRoundcubeDraftTransport({
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxCookieHeaderBytes: 1024,
    issueGrant: async () => {
      throw new Error('ISSUER_UNAVAILABLE');
    },
  });
  const session = {
    cookieHeader: () => 'roundcube_sessid=synthetic',
    updateCookies: jest.fn(),
    verifyIdentity: jest.fn(),
  };
  const beforeDispatch = jest.fn();
  await expect(
    transport(session, { mime: Buffer.from('draft'), reservation }, beforeDispatch),
  ).rejects.toThrow('ISSUER_UNAVAILABLE');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(beforeDispatch).not.toHaveBeenCalled();
});

it('rejects a grant shorter than the receiver accepts before dispatch', async () => {
  const { fetch, session, transport, issueGrant } = fixture();
  issueGrant.mockResolvedValueOnce('a'.repeat(43));
  const beforeDispatch = jest.fn();
  await expect(
    transport(session, { mime: Buffer.from('draft'), reservation }, beforeDispatch),
  ).rejects.toThrow('EMAIL_DRAFT_GRANT_UNAVAILABLE');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(beforeDispatch).not.toHaveBeenCalled();
});

it('does not dispatch after permission is revoked', async () => {
  const { fetch, session, transport } = fixture();
  await expect(
    transport(session, { mime: Buffer.from('draft'), reservation }, async () => {
      throw new Error('EMAIL_ACCESS_DENIED');
    }),
  ).rejects.toThrow('EMAIL_ACCESS_DENIED');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not POST if cancellation occurs between dispatch authorization and fetch', async () => {
  const { fetch, session, transport } = fixture();
  const controller = new AbortController();
  await expect(
    transport(
      session,
      { mime: Buffer.from('draft'), reservation },
      async () => {
        queueMicrotask(() => controller.abort());
      },
      controller.signal,
    ),
  ).rejects.toThrow('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('cancels an in-flight write without retrying the provider', async () => {
  const { fetch, session, transport } = fixture();
  const controller = new AbortController();
  fetch
    .mockReset()
    .mockResolvedValueOnce(json({ token }))
    .mockImplementationOnce(
      (_url: URL, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('request aborted')));
          controller.abort();
        }),
    );
  await expect(
    transport(
      session,
      { mime: Buffer.from('draft'), reservation },
      async () => {},
      controller.signal,
    ),
  ).rejects.toThrow('request aborted');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].signal).toBe(controller.signal);
  expect(fetch.mock.calls[1][1].signal).toBe(controller.signal);
});

it('dispatches updates bound to the previous UID and recognizes only explicit pre-write rejections', async () => {
  const { fetch, session, transport } = fixture();
  const previous = { uid: 7, uidValidity: 42 };
  fetch
    .mockReset()
    .mockResolvedValueOnce(json({ token }))
    .mockResolvedValueOnce(json({ code: 'EMAIL_DRAFT_CONFLICT' }, 409));
  const beforeDispatch = jest.fn();
  await expect(
    transport(session, { mime: Buffer.from('draft'), reservation, previous }, beforeDispatch),
  ).rejects.toThrow('EMAIL_DRAFT_CONFLICT');
  expect(fetch.mock.calls[1][0].searchParams.get('_action')).toBe('plugin.riverchat_draft_update');
  expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({
    mime: Buffer.from('draft').toString('base64'),
    operationId: reservation.operationId,
    previous,
  });
  expect(fetch.mock.calls[1][1].headers['x-riverchat-draft-grant']).toBe('a'.repeat(44));
  expect(beforeDispatch).toHaveBeenCalledTimes(1);
});

it('does not retry when the provider returns an unusable receipt', async () => {
  const { fetch, session, transport } = fixture();
  fetch
    .mockReset()
    .mockResolvedValueOnce(json({ token }))
    .mockResolvedValueOnce(json({ uid: 0 }));
  await expect(
    transport(session, { mime: Buffer.from('draft'), reservation }, async () => {}),
  ).rejects.toThrow('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
  expect(fetch).toHaveBeenCalledTimes(2);
});
