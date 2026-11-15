import {
  createRoundcubePrivateDraftProvider,
  createRoundcubePrivateDraftSourceProvider,
  createRoundcubePrivateReadProvider,
} from './roundcubeProvider';
import { createRoundcubeReadTransport } from './readTransport';
import * as cookieModule from './cookie';

const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};
const connection = {
  emailAddress: 'owner@example.test',
  authMode: 'password' as const,
  secret: 'synthetic-password',
  identity,
};
const input = { operation: 'folders' as const };
const draft = {
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  to: ['recipient@example.test'],
  cc: [],
  subject: '測試',
  text: 'Synthetic body',
};
const reservation = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: draft.operationId,
  attemptId: 'b63eddac-25cd-4246-8752-28617b02eff9',
  digest: 'a'.repeat(64),
};

function setup(providerIdentity = identity) {
  const loginPage = new Response(
    '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
    {
      headers: {
        'content-type': 'text/html',
        'set-cookie': 'roundcube_sessid=initial; Path=/; HttpOnly; Secure',
      },
    },
  );
  const loginResult = new Response(null, {
    status: 302,
    headers: {
      location: '/?_task=mail',
      'set-cookie': 'roundcube_sessauth=authenticated; Path=/; HttpOnly; Secure',
    },
  });
  const identityResponse = () =>
    new Response(JSON.stringify(providerIdentity), {
      headers: { 'content-type': 'application/json' },
    });
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(loginPage)
    .mockResolvedValueOnce(loginResult)
    .mockImplementation(async () => identityResponse());
  const deps = {
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    readSession: jest.fn().mockResolvedValue({ value: { folders: ['INBOX'] }, setCookies: [] }),
    maxBodyBytes: 4096,
    maxCookieHeaderBytes: 512,
    maxIdentityAttempts: 2,
  };
  return { deps, read: createRoundcubePrivateReadProvider(deps) };
}

it('binds draft source reads to the logged-in Roundcube principal and rechecks owner authorization', async () => {
  const { deps } = setup();
  const readSession = jest.fn().mockResolvedValue(Buffer.from('synthetic draft'));
  const authorize = jest.fn().mockResolvedValue(true);
  const read = createRoundcubePrivateDraftSourceProvider({ ...deps, readSession, authorize });
  expect((await read(connection)).toString()).toBe('synthetic draft');
  expect(authorize).toHaveBeenCalledTimes(4);
  expect(readSession.mock.calls[0][0].cookieHeader()).toBe('');
});

it('rejects the wrong Roundcube principal before reading another mailbox', async () => {
  const { deps } = setup({ ...identity, username: 'other@example.test' });
  const readSession = jest.fn();
  const read = createRoundcubePrivateDraftSourceProvider({
    ...deps,
    readSession,
    authorize: async () => true,
  });
  await expect(read(connection)).rejects.toThrow('EMAIL_LOGIN_IDENTITY_MISMATCH');
  expect(readSession).not.toHaveBeenCalled();
});

it('withholds read bytes if owner access is revoked while reading', async () => {
  const { deps } = setup();
  const authorize = jest
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const read = createRoundcubePrivateDraftSourceProvider({
    ...deps,
    readSession: async () => Buffer.from('private'),
    authorize,
  });
  await expect(read(connection)).rejects.toThrow('EMAIL_ACCESS_DENIED');
});

it('captures the original principal and secret before an asynchronous authorization', async () => {
  const { deps } = setup();
  const mutable = { ...connection, identity: { ...identity } };
  let release!: (value: boolean) => void;
  const authorize = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue(true);
  const read = createRoundcubePrivateDraftSourceProvider({
    ...deps,
    readSession: async () => Buffer.from('draft'),
    authorize,
  });
  const pending = read(mutable);
  mutable.identity.username = 'other@example.test';
  mutable.secret = 'other-secret';
  release(true);
  await expect(pending).rejects.toThrow('EMAIL_DRAFT_IDENTITY_CHANGED');
  const loginCall = deps.fetch.mock.calls.find(([, init]) => init.method === 'POST');
  expect(loginCall).toBeUndefined();
});

it('rejects identity replacement while draft reading is pending', async () => {
  const { deps } = setup();
  const mutable = { ...connection, identity: { ...identity } };
  let release!: (value: Buffer) => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const read = createRoundcubePrivateDraftSourceProvider({
    ...deps,
    authorize: async () => true,
    readSession: () =>
      new Promise<Buffer>((resolve) => {
        release = resolve;
        entered();
      }),
  });
  const pending = read(mutable);
  await ready;
  mutable.identity = { ...identity, username: 'other@example.test' };
  release(Buffer.from('draft'));
  await expect(pending).rejects.toThrow('EMAIL_DRAFT_IDENTITY_CHANGED');
});

it('rejects identity changes while the isolated cookie jar is being cleared', async () => {
  const { deps } = setup();
  const mutable = { ...connection, identity: { ...identity } };
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const original = cookieModule.createRoundcubeCookieJar;
  const spy = jest.spyOn(cookieModule, 'createRoundcubeCookieJar').mockImplementation((url) => {
    const jar = original(url);
    let clears = 0;
    return {
      ...jar,
      clearCookies: async () => {
        await jar.clearCookies();
        clears += 1;
        if (clears > 1)
          await new Promise<void>((resolve) => {
            release = resolve;
            entered();
          });
      },
    };
  });
  try {
    const read = createRoundcubePrivateDraftSourceProvider({
      ...deps,
      readSession: async () => Buffer.from('draft'),
      authorize: async () => true,
    });
    const pending = read(mutable);
    await ready;
    mutable.identity.username = 'other@example.test';
    release();
    await expect(pending).rejects.toThrow('EMAIL_DRAFT_IDENTITY_CHANGED');
  } finally {
    spy.mockRestore();
  }
});

it('uses one login and one provider read for a multi-message batch, then clears its session', async () => {
  const { deps, read } = setup();
  const batch = {
    operation: 'read_many' as const,
    folder: 'INBOX',
    uids: ['1', '2', '3', '4', '5'],
    bodyMaxBytes: 2048,
    uidValidity: '12',
  };
  await read(connection, batch);
  expect(deps.readSession).toHaveBeenCalledTimes(1);
  expect(deps.readSession.mock.calls[0][1]).toEqual(batch);
  expect(deps.fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  expect(deps.readSession.mock.calls[0][0].cookieHeader()).toBe('');
});

it('reduces twenty isolated login/read exchanges to one batch using the real HTTP transport', async () => {
  const fetch = jest.fn(async (url: URL, init: RequestInit) => {
    if (url.searchParams.get('_task') === 'login') {
      if (init.method === 'GET')
        return new Response(
          '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
          {
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'roundcube_sessid=synthetic; Path=/; HttpOnly; Secure',
            },
          },
        );
      return new Response(null, {
        status: 302,
        headers: {
          location: '/?_task=mail',
          'set-cookie': 'roundcube_sessauth=synthetic; Path=/; HttpOnly; Secure',
        },
      });
    }
    const action = url.searchParams.get('_action');
    if (action === 'plugin.riverchat_read_token')
      return new Response('{"token":"syntheticToken123456789"}', {
        headers: { 'content-type': 'application/json' },
      });
    if (action === 'plugin.riverchat_email_read') {
      const request = JSON.parse(String(init.body));
      const message = (uid: string) => ({
        message: {
          uid,
          subject: 'Synthetic',
          from: '',
          to: '',
          cc: '',
          date: '',
          size: 1,
          flags: [],
        },
        body: 'Synthetic excerpt',
        bodyTruncated: false,
        bodyUnavailable: false,
        attachments: [],
        attachmentsTruncated: false,
      });
      return new Response(
        JSON.stringify(
          request.operation === 'read_many'
            ? { messages: request.uids.map(message), uidValidity: '12' }
            : message(request.uid),
        ),
        { headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify(identity), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const deps = {
    baseUrl: 'https://roundcube.example.test/',
    fetch,
    maxBodyBytes: 16384,
    maxCookieHeaderBytes: 512,
    maxIdentityAttempts: 2,
  };
  const read = createRoundcubePrivateReadProvider({
    ...deps,
    readSession: createRoundcubeReadTransport(deps),
  });
  const uids = Array.from({ length: 20 }, (_, i) => String(i + 1));
  for (const uid of uids) await read(connection, { operation: 'read', folder: 'INBOX', uid });
  const before = fetch.mock.calls.length;
  expect(
    fetch.mock.calls.filter(
      ([url, init]) => url.searchParams.get('_task') === 'login' && init.method === 'POST',
    ),
  ).toHaveLength(20);
  fetch.mockClear();
  const result = await read(connection, {
    operation: 'read_many',
    folder: 'INBOX',
    uids,
    bodyMaxBytes: 2048,
    uidValidity: '12',
  });
  expect(result).toMatchObject({ messages: uids.map((uid) => ({ message: { uid } })) });
  expect(
    fetch.mock.calls.filter(
      ([url, init]) => url.searchParams.get('_task') === 'login' && init.method === 'POST',
    ),
  ).toHaveLength(1);
  expect(fetch.mock.calls).toHaveLength(6);
  expect(before).toBe(120);
});

it('binds the draft sender to the verified mailbox and clears its session', async () => {
  const { deps } = setup();
  const beforeDispatch = jest.fn().mockResolvedValue(undefined);
  const saveSession = jest.fn(
    async (
      ...[session, payload, authorize]: Parameters<
        Parameters<typeof createRoundcubePrivateDraftProvider>[0]['saveSession']
      >
    ) => {
      expect(session.cookieHeader()).toContain('roundcube_sessauth=authenticated');
      expect(payload.mime.toString('utf8')).toContain('From: owner@example.test');
      expect(payload.reservation).toEqual(reservation);
      await authorize();
      return { value: { uid: 7, uidValidity: 4 }, setCookies: [] };
    },
  );
  const save = createRoundcubePrivateDraftProvider({ ...deps, saveSession });
  await expect(save(connection, draft, beforeDispatch, reservation)).resolves.toEqual({
    uid: 7,
    uidValidity: 4,
  });
  expect(beforeDispatch).toHaveBeenCalledTimes(1);
  expect(saveSession.mock.calls[0][0].cookieHeader()).toBe('');
});

it('creates a draft with the mailbox address when the provider uses a login alias', async () => {
  const alias = { ...identity, username: 'owner-alias' };
  const { deps } = setup(alias);
  const saveSession = jest.fn(async (_session, payload) => {
    expect(payload.mime.toString('utf8')).toContain('From: owner@example.test');
    return { value: { uid: 7, uidValidity: 4 }, setCookies: [] };
  });
  const save = createRoundcubePrivateDraftProvider({ ...deps, saveSession });
  await expect(
    save({ ...connection, identity: alias }, draft, async () => {}, reservation),
  ).resolves.toEqual({ uid: 7, uidValidity: 4 });
  expect(saveSession).toHaveBeenCalledTimes(1);
  expect(new URLSearchParams(deps.fetch.mock.calls[1][1].body).get('_user')).toBe('owner-alias');
});

it('aborts an in-flight login before opening a draft write', async () => {
  const { deps } = setup();
  const controller = new AbortController();
  deps.fetch.mockReset().mockImplementationOnce(
    async (_url: URL, init: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
        controller.abort();
      }),
  );
  const saveSession = jest.fn();
  const save = createRoundcubePrivateDraftProvider({ ...deps, saveSession });
  await expect(
    save(connection, draft, async () => {}, reservation, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(saveSession).not.toHaveBeenCalled();
});

it('withholds a draft receipt when the authenticated identity changes after dispatch', async () => {
  const { deps } = setup();
  const saveSession = jest.fn(async () => {
    deps.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...identity, username: 'other@example.test' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    return { value: { uid: 7, uidValidity: 4 }, setCookies: [] };
  });
  const save = createRoundcubePrivateDraftProvider({ ...deps, saveSession });
  await expect(save(connection, draft, async () => {}, reservation)).rejects.toThrow(
    'EMAIL_IDENTITY_MISMATCH',
  );
});

it('verifies the session before and after reading with the same isolated cookie jar', async () => {
  const { deps, read } = setup();
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.readSession).toHaveBeenCalledWith(
    expect.objectContaining({
      cookieHeader: expect.any(Function),
      updateCookies: expect.any(Function),
      verifyIdentity: expect.any(Function),
    }),
    input,
  );
  expect(deps.readSession.mock.calls[0][0].cookieHeader()).toBe('');
  expect(deps.fetch).toHaveBeenCalledTimes(4);
});

it('composes the read transport with the identity checks and rotated cookie', async () => {
  const { deps } = setup();
  deps.fetch.mockImplementation(async (url: URL) => {
    if (url.searchParams.get('_action') === 'plugin.riverchat_read_token') {
      return new Response('{"token":"syntheticToken123456789"}', {
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.searchParams.get('_action') === 'plugin.riverchat_email_read') {
      return new Response('{"folders":["INBOX"]}', {
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'roundcube_sessauth=rotated; Path=/; HttpOnly; Secure',
        },
      });
    }
    return new Response(JSON.stringify(identity), {
      headers: { 'content-type': 'application/json' },
    });
  });
  const readSession = createRoundcubeReadTransport(deps);
  const read = createRoundcubePrivateReadProvider({ ...deps, readSession });
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.fetch.mock.calls[4][0].searchParams.get('_action')).toBe(
    'plugin.riverchat_email_read',
  );
  expect(deps.fetch.mock.calls[5][1].headers.cookie).toContain('roundcube_sessauth=rotated');
});

it('does not read when the authenticated mailbox is not the trusted identity', async () => {
  const { deps, read } = setup();
  await expect(
    read({ ...connection, identity: { ...identity, username: 'other@example.test' } }, input),
  ).rejects.toThrow('EMAIL_LOGIN_IDENTITY_MISMATCH');
  expect(deps.readSession).not.toHaveBeenCalled();
});

it('reads the registered mailbox when the provider uses a login alias', async () => {
  const alias = { ...identity, username: 'owner-alias' };
  const { deps, read } = setup(alias);
  await expect(read({ ...connection, identity: alias }, input)).resolves.toEqual({
    folders: ['INBOX'],
  });
  expect(deps.readSession).toHaveBeenCalledTimes(1);
  expect(new URLSearchParams(deps.fetch.mock.calls[1][1].body).get('_user')).toBe('owner-alias');
});

it('discards the result when session identity changes during reading', async () => {
  const { deps, read } = setup();
  deps.readSession.mockImplementationOnce(async () => {
    deps.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...identity, username: 'other@example.test' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    return { value: { folders: ['INBOX'] }, setCookies: [] };
  });
  await expect(read(connection, input)).rejects.toThrow('EMAIL_IDENTITY_MISMATCH');
});

it('verifies rotated session cookies before returning the result', async () => {
  const { deps, read } = setup();
  deps.readSession.mockResolvedValueOnce({
    value: { folders: ['INBOX'] },
    setCookies: ['roundcube_sessauth=rotated; Path=/; HttpOnly; Secure'],
  });
  await expect(read(connection, input)).resolves.toEqual({ folders: ['INBOX'] });
  expect(deps.fetch.mock.calls[3][1].headers.cookie).toContain('roundcube_sessauth=rotated');
});

it('does not return results if rotated cookies have an unsafe scope', async () => {
  const { deps, read } = setup();
  deps.readSession.mockResolvedValueOnce({
    value: { folders: ['INBOX'] },
    setCookies: ['roundcube_sessauth=rotated; Domain=example.test; Path=/; HttpOnly; Secure'],
  });
  await expect(read(connection, input)).rejects.toThrow('EMAIL_COOKIE_SCOPE_INVALID');
  expect(deps.fetch).toHaveBeenCalledTimes(3);
});

it('fails closed for unsupported OAuth without sending the token as a password', async () => {
  const { deps, read } = setup();
  await expect(read({ ...connection, authMode: 'oauth2' }, input)).rejects.toThrow(
    'EMAIL_AUTH_MODE_UNSUPPORTED',
  );
  expect(deps.fetch).not.toHaveBeenCalled();
  expect(deps.readSession).not.toHaveBeenCalled();
});

it('keeps concurrent users in separate Roundcube sessions', async () => {
  const { deps } = setup();
  let nextSession = 0;
  const sessionOwners = new Map<string, string>();
  deps.fetch.mockReset().mockImplementation(async (url: URL, init: RequestInit) => {
    if (url.searchParams.get('_task') === 'login' && init.method === 'GET') {
      const session = `session${++nextSession}`;
      return new Response(
        '<input name="_token" value="synthetic-token-123456789"><input name="_user"><input name="_pass">',
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': `roundcube_sessid=${session}; Path=/; HttpOnly; Secure`,
          },
        },
      );
    }
    const cookie = (init.headers as Record<string, string>).cookie;
    const session = /roundcube_sessid=([^;]+)/.exec(cookie)?.[1];
    if (!session) throw new Error('Missing synthetic session');
    if (url.searchParams.get('_task') === 'login') {
      const username = new URLSearchParams(String(init.body)).get('_user');
      if (!username) throw new Error('Missing synthetic identity');
      sessionOwners.set(session, username);
      return new Response(null, { status: 302, headers: { location: '/?_task=mail' } });
    }
    return new Response(JSON.stringify({ ...identity, username: sessionOwners.get(session) }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  deps.readSession.mockImplementation(async (session: { cookieHeader: () => string }) => {
    const cookie = session.cookieHeader();
    const sessionId = /roundcube_sessid=([^;]+)/.exec(cookie)?.[1];
    return { value: { owner: sessionId && sessionOwners.get(sessionId) }, setCookies: [] };
  });
  const read = createRoundcubePrivateReadProvider(deps);
  const result = await Promise.all([
    read(connection, input),
    read(
      {
        ...connection,
        emailAddress: 'other@example.test',
        identity: { ...identity, username: 'other@example.test' },
      },
      input,
    ),
  ]);
  expect(result).toEqual([{ owner: 'owner@example.test' }, { owner: 'other@example.test' }]);
});
