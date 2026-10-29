import { PermissionTypes } from 'librechat-data-provider';
import type { PersonalEmailOwnerDeps } from './personal-email';
import {
  assignPersonalEmailOwner,
  createAdminPersonalEmailHandler,
  createAdminPersonalEmailRemoveHandler,
  createPersonalEmailHandlers,
  verifyPersonalEmailIdentity,
} from './personal-email';

const actorId = '0123456789abcdef01234567';
const account = { accountId: 17, emailAddress: 'owner@example.com', isDelegated: false };
const mailbox = { databaseId: 31, name: 'INBOX', specialRole: 'inbox', shared: false };

function setup(request?: jest.Mock) {
  const deps = {
    withTenantContext: jest.fn((_tenantId, next) => next()),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: { [PermissionTypes.NEXTCLOUD_EMAIL]: { USE: true, READ: true } },
    }),
    getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
    findBinding: jest.fn().mockResolvedValue({ serverKey: 'https://cloud.example.com/index.php/apps/mail/api', nextcloudUserId: 'owner', encryptedCredential: JSON.stringify({ username: 'owner', appPassword: 'secret' }) }),
    decrypt: jest.fn(async (value: string) => value),
    request:
      request ??
      jest.fn(async (input: URL | RequestInfo) => {
        const url = new URL(input.toString());
        if (url.pathname.endsWith('/ocs/v1.php/cloud/user')) {
          return new Response(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'owner' } } }));
        }
        let body: unknown = [
          {
            databaseId: 9,
            mailboxId: mailbox.databaseId,
            subject: 'Private message',
            from: [],
            dateInt: 1,
            previewText: 'Private preview',
          },
        ];
        if (url.pathname.endsWith('/accounts')) body = [account];
        if (url.pathname.endsWith('/mailboxes')) body = { mailboxes: [mailbox] };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    logError: jest.fn(),
  };
  const req = {
    user: { _id: { toString: () => actorId }, tenantId: 'tenant', role: 'USER' },
    body: { username: 'owner', appPassword: 'secret' },
    query: {} as Record<string, string>,
    personalEmail: { emailUrl: 'https://cloud.example.com/apps/mail', credentials: { username: 'owner', appPassword: 'secret' } },
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  };
  return { deps, handlers: createPersonalEmailHandlers(deps), req, res };
}

describe('personal Nextcloud email', () => {
  it('validates and canonicalizes owner IDs at the admin API boundaries', async () => {
    const findOwnerById = jest.fn().mockResolvedValue({ tenantId: 'tenant' });
    const assign = jest.fn().mockResolvedValue('created');
    const remove = jest.fn().mockResolvedValue(true);
    const handler = createAdminPersonalEmailHandler({
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById,
      encrypt: jest.fn().mockResolvedValue('encrypted'),
      request: jest.fn().mockResolvedValue(new Response(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'owner' } } }))),
      assign,
      logError: jest.fn(),
    });
    const removeHandler = createAdminPersonalEmailRemoveHandler({ remove, logError: jest.fn() });
    const { req, res } = setup();
    const body = { ownerId: actorId.toUpperCase(), nextcloudUserId: 'owner', username: 'alias', appPassword: 'secret' };
    await handler({ ...req, body } as never, res as never);
    expect(findOwnerById).toHaveBeenCalledWith(actorId);
    expect(assign).toHaveBeenCalledWith(expect.objectContaining({ ownerId: actorId }));
    await removeHandler({ ...req, body } as never, res as never);
    expect(remove).toHaveBeenCalledWith('tenant', actorId, 'owner');

    findOwnerById.mockClear();
    assign.mockClear();
    remove.mockClear();
    for (const ownerId of ['bad', 'g'.repeat(24), ` ${actorId}`, `${actorId}0`]) {
      res.status.mockClear();
      await handler({ ...req, body: { ...body, ownerId } } as never, res as never);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenLastCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_BINDING_INPUT_INVALID' });
      await removeHandler({ ...req, body: { ...body, ownerId } } as never, res as never);
      expect(res.status).toHaveBeenLastCalledWith(400);
      expect(res.json).toHaveBeenLastCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_BINDING_INPUT_INVALID' });
    }
    expect(findOwnerById).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it('removes only an explicitly identified binding in the authenticated tenant', async () => {
    const remove = jest.fn().mockResolvedValue(false);
    const handler = createAdminPersonalEmailRemoveHandler({ remove, logError: jest.fn() });
    const { req, res } = setup();
    await handler({ ...req, body: { ownerId: actorId, nextcloudUserId: 'owner' } } as never, res as never);
    expect(remove).toHaveBeenCalledWith('tenant', actorId, 'owner');
    expect(res.status).toHaveBeenCalledWith(404);
    remove.mockResolvedValueOnce(true);
    await handler({ ...req, body: { ownerId: actorId, nextcloudUserId: 'owner' } } as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it('rejects incomplete removal input without deleting', async () => {
    const remove = jest.fn();
    const handler = createAdminPersonalEmailRemoveHandler({ remove, logError: jest.fn() });
    const { req, res } = setup();
    await handler({ ...req, body: { ownerId: actorId, nextcloudUserId: ' ' } } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(remove).not.toHaveBeenCalled();
  });

  it('reports multiple non-delegated accounts without selecting one', async () => {
    const request = jest.fn().mockResolvedValue(new Response(JSON.stringify([account, { ...account, accountId: 18, emailAddress: 'second@example.com' }])));
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not select an account when another account has unknown ownership', async () => {
    const request = jest.fn().mockResolvedValue(new Response(JSON.stringify([account, { accountId: 18, emailAddress: 'second@example.com' }])));
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('returns only a safe success indicator when an administrator assigns a verified owner', async () => {
    const handler = createAdminPersonalEmailHandler({
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest.fn().mockResolvedValue({ tenantId: 'tenant' }),
      encrypt: jest.fn().mockResolvedValue('encrypted-value'),
      request: jest.fn().mockResolvedValue(new Response(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'owner' } } }))),
      assign: jest.fn().mockResolvedValue('created'),
      logError: jest.fn(),
    });
    const { req, res } = setup();
    const request = { ...req, body: { ownerId: actorId, nextcloudUserId: 'owner', username: 'alias', appPassword: 'test-password' } };
    await handler(request as never, res as never);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('test-password');
  });
  it('does not expose credentials or provider error text when an admin assignment fails', async () => {
    const logError = jest.fn();
    const assign = jest.fn();
    const handler = createAdminPersonalEmailHandler({
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest.fn().mockResolvedValue({ tenantId: 'tenant' }),
      encrypt: jest.fn(),
      request: jest.fn().mockRejectedValue(new Error('test-password and sensitive provider text')),
      assign,
      logError,
    });
    const { req, res } = setup();
    const request = { ...req, body: { ownerId: actorId, nextcloudUserId: 'owner', username: 'alias', appPassword: 'test-password' } };
    await handler(request as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('test-password');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('test-password');
    expect(assign).not.toHaveBeenCalled();
  });
  it.each([
    ['missing configuration', { getEmailUrl: jest.fn().mockResolvedValue(undefined) }, 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED'],
    ['invalid configuration', { getEmailUrl: jest.fn().mockResolvedValue('sensitive-invalid-url') }, 'NEXTCLOUD_EMAIL_URL_INVALID'],
    ['rejected credentials', { request: jest.fn().mockResolvedValue(new Response(null, { status: 401 })) }, 'NEXTCLOUD_EMAIL_AUTH_FAILED'],
    ['forbidden credentials', { request: jest.fn().mockResolvedValue(new Response('private-response', { status: 403 })) }, 'NEXTCLOUD_EMAIL_ACCESS_DENIED'],
    ['invalid identity response', { request: jest.fn().mockResolvedValue(new Response('private-response')) }, 'PERSONAL_EMAIL_IDENTITY_RESPONSE_INVALID'],
    ['network failure', { request: jest.fn().mockRejectedValue(new Error('private-response')) }, 'Nextcloud request'],
    ['interrupted response', { request: jest.fn().mockImplementation(async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private-response')); } }))) }, 'PERSONAL_EMAIL_IDENTITY_READ_FAILED'],
    ['database failure', { assign: jest.fn().mockRejectedValue(new Error('private database detail')) }, 'binding storage'],
  ])('logs safe diagnostics for %s without exposing credentials', async (_name, overrides, diagnostic) => {
    const logError = jest.fn();
    const handler = createAdminPersonalEmailHandler({
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest.fn().mockResolvedValue({ tenantId: 'tenant' }),
      encrypt: jest.fn().mockResolvedValue('encrypted-value'),
      request: jest.fn().mockResolvedValue(new Response(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'owner' } } }))),
      assign: jest.fn().mockResolvedValue('created'),
      ...overrides,
      logError,
    });
    const { req, res } = setup();
    await handler({ ...req, body: { ownerId: actorId, nextcloudUserId: 'owner', username: 'alias', appPassword: 'test-password' } } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(JSON.stringify(logError.mock.calls)).toContain(diagnostic);
    expect(JSON.stringify(logError.mock.calls)).not.toContain('test-password');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('private database detail');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('sensitive-invalid-url');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('private-response');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('encrypted-value');
    expect(JSON.stringify(logError.mock.calls)).not.toContain('alias');
    expect(JSON.stringify(logError.mock.calls)).not.toContain(Buffer.from('alias:test-password').toString('base64'));
  });
  it('verifies a designated owner before encrypting and atomically assigning credentials', async () => {
    const deps: PersonalEmailOwnerDeps = {
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest.fn().mockResolvedValue({ tenantId: 'tenant-a' }),
      encrypt: jest.fn().mockResolvedValue('ciphertext'),
      request: jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'nextcloud-id' } },
          }),
        ),
      ),
      assign: jest.fn().mockResolvedValue('created'),
    };
    const input = {
      tenantId: 'tenant-a',
      ownerId: 'user-a',
      nextcloudUserId: 'nextcloud-id',
      username: 'alias',
      appPassword: 'test-password',
    };
    await expect(assignPersonalEmailOwner(deps, input)).resolves.toEqual({ ok: true });
    expect(deps.findOwnerById).toHaveBeenCalledWith('user-a');
    expect(deps.assign).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      ownerId: 'user-a',
      serverKey: 'https://cloud.example.com/index.php/apps/mail/api',
      nextcloudUserId: 'nextcloud-id',
      encryptedCredential: 'ciphertext',
    });
  });

  it('does not assign credentials for a missing tenant owner or an identity mismatch', async () => {
    const deps: PersonalEmailOwnerDeps = {
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ tenantId: 'tenant-a' }),
      encrypt: jest.fn(),
      request: jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'other-user' } },
          }),
        ),
      ),
      assign: jest.fn(),
    };
    const input = {
      tenantId: 'tenant-a',
      ownerId: 'user-a',
      nextcloudUserId: 'owner',
      username: 'alias',
      appPassword: 'test-password',
    };
    await expect(assignPersonalEmailOwner(deps, input)).resolves.toEqual({
      ok: false,
      code: 'OWNER_NOT_FOUND',
    });
    await expect(assignPersonalEmailOwner(deps, input)).rejects.toThrow(
      'PERSONAL_EMAIL_OWNER_MISMATCH',
    );
    expect(deps.encrypt).not.toHaveBeenCalled();
    expect(deps.assign).not.toHaveBeenCalled();
  });

  it('reports an atomic repository conflict instead of claiming another user was bound', async () => {
    const deps: PersonalEmailOwnerDeps = {
      getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
      findOwnerById: jest
        .fn()
        .mockImplementation(async (id: string) => ({
          tenantId: id === 'user-a' ? 'tenant-a' : 'tenant-b',
        })),
      encrypt: jest.fn().mockResolvedValue('ciphertext'),
      request: jest.fn().mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'same-nextcloud-user' } },
            }),
          ),
      ),
      assign: jest.fn().mockResolvedValueOnce('created').mockResolvedValueOnce('conflict'),
    };
    const input = {
      tenantId: 'tenant-a',
      ownerId: 'user-a',
      nextcloudUserId: 'same-nextcloud-user',
      username: 'alias',
      appPassword: 'test-password',
    };
    await expect(assignPersonalEmailOwner(deps, input)).resolves.toEqual({ ok: true });
    await expect(
      assignPersonalEmailOwner(deps, { ...input, tenantId: 'tenant-b', ownerId: 'user-b' }),
    ).resolves.toEqual({ ok: false, code: 'BINDING_CONFLICT' });
  });
  it('uses the authenticated OCS user ID rather than the login name or email', async () => {
    const request = jest.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            ocs: {
              meta: { status: 'ok', statuscode: 100 },
              data: { id: 'nextcloud-user', email: 'other@example.com' },
            },
          }),
        ),
    );
    await expect(
      verifyPersonalEmailIdentity(
        'https://cloud.example.com/sub/apps/mail',
        {
          username: 'login-alias',
          appPassword: 'test-password',
        },
        'nextcloud-user',
        request,
      ),
    ).resolves.toBe('nextcloud-user');
    expect(request.mock.calls[0][0].toString()).toBe(
      'https://cloud.example.com/sub/ocs/v1.php/cloud/user?format=json',
    );
    expect(request.mock.calls[0][1]).toEqual(
      expect.objectContaining({ redirect: 'error', method: 'GET' }),
    );
  });

  it.each([
    { ocs: { meta: { status: 'ok', statuscode: 100 }, data: { email: 'owner@example.com' } } },
    { ocs: { meta: { status: 'failure', statuscode: 100 }, data: { id: 'owner' } } },
    { ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: ' ' } } },
  ])('rejects an unverified or missing identity %#', async (payload) => {
    const request = jest.fn(async () => new Response(JSON.stringify(payload)));
    await expect(
      verifyPersonalEmailIdentity(
        'https://cloud.example.com/apps/mail',
        {
          username: 'login-alias',
          appPassword: 'test-password',
        },
        'owner',
        request,
      ),
    ).rejects.toThrow('PERSONAL_EMAIL_IDENTITY_RESPONSE_INVALID');
  });

  it('rejects authentication failure without including the provider body', async () => {
    const request = jest.fn(
      async () => new Response('sensitive provider response', { status: 401 }),
    );
    await expect(
      verifyPersonalEmailIdentity(
        'https://cloud.example.com/apps/mail',
        {
          username: 'login-alias',
          appPassword: 'test-password',
        },
        'owner',
        request,
      ),
    ).rejects.toThrow('NEXTCLOUD_EMAIL_AUTH_FAILED');
  });

  it('rejects credentials that resolve to a different owner', async () => {
    const request = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'other-user' } },
          }),
        ),
    );
    await expect(
      verifyPersonalEmailIdentity(
        'https://cloud.example.com/apps/mail',
        {
          username: 'login-alias',
          appPassword: 'test-password',
        },
        'expected-owner',
        request,
      ),
    ).rejects.toThrow('PERSONAL_EMAIL_OWNER_MISMATCH');
  });

  it('refuses missing owner identity and insecure server URLs before sending credentials', async () => {
    const request = jest.fn();
    const credentials = { username: 'login-alias', appPassword: 'test-password' };
    await expect(
      verifyPersonalEmailIdentity('https://cloud.example.com/apps/mail', credentials, '', request),
    ).rejects.toThrow('PERSONAL_EMAIL_OWNER_ID_REQUIRED');
    await expect(
      verifyPersonalEmailIdentity(
        'http://cloud.example.com/apps/mail',
        credentials,
        'owner',
        request,
      ),
    ).rejects.toThrow('NEXTCLOUD_EMAIL_URL_INVALID');
    expect(request).not.toHaveBeenCalled();
  });
  it('rejects personal email without an administrator owner binding', async () => {
    const { deps, handlers, req, res } = setup();
    deps.findBinding.mockResolvedValue(null);
    const next = jest.fn();
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'PERSONAL_EMAIL_NOT_CONNECTED',
    });
    expect(next).not.toHaveBeenCalled();
    expect(deps.request).not.toHaveBeenCalled();
  });
  it('rejects a request without tenant context', () => {
    const { deps, handlers, req, res } = setup();
    req.user.tenantId = '';
    const next = jest.fn();
    handlers.tenantContext(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(deps.withTenantContext).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('looks up credentials only for the authenticated actor', async () => {
    const { deps, handlers, req, res } = setup();
    const next = jest.fn();
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, next);
    expect(deps.findBinding).toHaveBeenCalledWith('tenant', actorId);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.personalEmail.credentials).toEqual({ username: 'owner', appPassword: 'secret' });
  });

  it('rejects a second user with no assigned binding without fetching identity or mail', async () => {
    const { deps, handlers, req, res } = setup();
    req.user._id = { toString: () => 'other-user' };
    deps.findBinding.mockResolvedValue(null);
    const next = jest.fn();
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, next);
    expect(deps.findBinding).toHaveBeenCalledWith('tenant', 'other-user');
    expect(deps.request).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('rejects a binding when verified Nextcloud identity belongs to someone else', async () => {
    const request = jest.fn(async () => new Response(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { id: 'another-user' } } })));
    const { handlers, req, res } = setup(request);
    const next = jest.fn();
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_MISMATCH' });
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a binding when the configured Nextcloud server has changed', async () => {
    const { deps, handlers, req, res } = setup();
    deps.getEmailUrl.mockResolvedValue('https://other.example.com/apps/mail');
    const next = jest.fn();
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(deps.request).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('does not treat an empty stored credential as a disconnected account', async () => {
    const { deps, handlers, req, res } = setup();
    deps.findBinding.mockResolvedValue({ serverKey: 'https://cloud.example.com/index.php/apps/mail/api', nextcloudUserId: 'owner', encryptedCredential: '' });
    await handlers.requireVerifiedOwnerBinding(req as never, res as never, jest.fn());
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'PERSONAL_EMAIL_OWNER_VERIFICATION_FAILED',
    });
    expect(deps.request).not.toHaveBeenCalled();
  });

  it('lists only mailboxes belonging to the connected user account', async () => {
    const { handlers, req, res } = setup();
    await handlers.listMailboxes(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({
      emailAddress: account.emailAddress,
      mailboxes: [{ id: mailbox.databaseId, name: mailbox.name, specialRole: 'inbox' }],
    });
  });

  it.each([
    { accountId: 17, isDelegated: false },
    { accountId: 17, isDelegated: false, emailAddress: '   ' },
    { accountId: 17, isDelegated: false, emailAddress: 123 },
    { accountId: 17, isDelegated: false, email: 'owner@example.com' },
  ])('rejects an owned account without a valid emailAddress %#', async (invalidAccount) => {
    const request = jest.fn(async () => new Response(JSON.stringify([invalidAccount])));
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_MAILBOXES_FAILED' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('requests mailboxes only for the owned account when a delegated account exists', async () => {
    const request = jest.fn(async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      if (url.pathname.endsWith('/accounts')) {
        return new Response(JSON.stringify([{ accountId: 99, isDelegated: true }, account]));
      }
      expect(url.searchParams.get('accountId')).toBe(String(account.accountId));
      return new Response(JSON.stringify({ mailboxes: [mailbox] }));
    });
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(request).toHaveBeenCalledTimes(2);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each([
    [{ ...account, isDelegated: true }],
    [{ accountId: account.accountId, emailAddress: account.emailAddress }],
  ])('rejects delegated or unverified account ownership %#', async (accounts) => {
    const request = jest.fn(async () => new Response(JSON.stringify(accounts)));
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({ success: false, error_code: 'PERSONAL_EMAIL_MAILBOXES_FAILED' });
  });

  it('cancels an oversized provider response instead of returning data', async () => {
    let cancelled = false;
    const request = jest.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2_000_001)); },
      cancel() { cancelled = true; },
    })));
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(cancelled).toBe(true);
    expect(res.status).toHaveBeenCalledWith(502);
  });

  it('does not return or read mailboxes marked shared', async () => {
    const request = jest.fn(async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      const body = url.pathname.endsWith('/accounts') ? [account] : { mailboxes: [mailbox, { ...mailbox, databaseId: 44, shared: true }] };
      return new Response(JSON.stringify(body));
    });
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ emailAddress: account.emailAddress, mailboxes: [{ id: 31, name: 'INBOX', specialRole: 'inbox' }] });
    req.query.mailboxId = '44';
    await handlers.listMessages(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('fails closed when a mailbox has no trusted shared indicator', async () => {
    const request = jest.fn(async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      const body = url.pathname.endsWith('/accounts') ? [account] : { mailboxes: [{ databaseId: 31, name: 'INBOX' }] };
      return new Response(JSON.stringify(body));
    });
    const { handlers, req, res } = setup(request);
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
  });

  it.each([401])('reports provider status %s so the user can reconnect', async (status) => {
    const { handlers, req, res } = setup(jest.fn(async () => new Response(null, { status })));
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED',
    });
  });

  it('does not misreport a provider access denial as an expired password', async () => {
    const { handlers, req, res } = setup(jest.fn(async () => new Response('', { status: 403 })));
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED',
    });
  });

  it.each(['listMessages', 'getMessage'] as const)(
    'reports upstream denial during %s without exposing a message',
    async (method) => {
      const request = jest.fn(async (input: URL | RequestInfo) => {
        const url = new URL(input.toString());
        if (url.pathname.endsWith('/accounts')) return new Response(JSON.stringify([account]));
        if (url.pathname.endsWith('/mailboxes'))
          return new Response(JSON.stringify({ mailboxes: [mailbox] }));
        return new Response('', { status: 403 });
      });
      const { handlers, req, res } = setup(request);
      req.query.mailboxId = String(mailbox.databaseId);
      (req as { params?: { id: string } }).params = { id: '9' };
      await handlers[method](req as never, res as never);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED',
      });
    },
  );

  it('sends the Nextcloud API request header', async () => {
    const { deps, handlers, req, res } = setup();
    await handlers.listMailboxes(req as never, res as never);
    expect(deps.request).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ headers: expect.objectContaining({ 'OCS-APIRequest': 'true' }) }),
    );
  });

  it('reports expired credentials even if cancelling the provider response fails', async () => {
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        return Promise.reject(new Error('cancel failed'));
      },
    });
    const { handlers, req, res } = setup(
      jest.fn(async () => new Response(stream, { status: 401 })),
    );
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED',
    });
  });

  it('rejects a mailbox id not returned for the owner account', async () => {
    const { handlers, req, res } = setup();
    req.query.mailboxId = '999';
    await handlers.listMessages(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'PERSONAL_EMAIL_MAILBOX_ACCESS_DENIED',
    });
  });

  it('returns messages only after verifying the mailbox belongs to the owner account', async () => {
    const { handlers, req, res } = setup();
    req.query.mailboxId = String(mailbox.databaseId);
    await handlers.listMessages(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({
      messages: [
        {
          id: 9,
          subject: 'Private message',
          from: [],
          sentAt: 1,
          preview: 'Private preview',
        },
      ],
    });
  });

  it('reads a message body only when the provider confirms its mailbox', async () => {
    const request = jest.fn(async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      let body: unknown = { mailboxId: mailbox.databaseId, body: '<p>Private body</p>' };
      if (url.pathname.endsWith('/accounts')) body = [account];
      if (url.pathname.endsWith('/mailboxes')) body = { mailboxes: [mailbox] };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const { handlers, req, res } = setup(request);
    req.query.mailboxId = String(mailbox.databaseId);
    (req as { params?: { id: string } }).params = { id: '9' };
    await handlers.getMessage(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({ html: '<p>Private body</p>' });
  });

  it('fails closed when the user role lacks email read access', async () => {
    const { deps, handlers, req, res } = setup();
    deps.getRoleByName.mockResolvedValue({
      permissions: { [PermissionTypes.NEXTCLOUD_EMAIL]: { USE: true, READ: false } },
    });
    const next = jest.fn();
    await handlers.checkAccess(req as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
