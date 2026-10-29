import { PermissionTypes } from 'librechat-data-provider';
import { createPersonalEmailHandlers } from './personal-email';

const actorId = '0123456789abcdef01234567';
const account = { accountId: 17, email: 'owner@example.com', isDelegated: false };
const mailbox = { databaseId: 31, name: 'INBOX', specialRole: 'inbox' };

function setup(request?: jest.Mock) {
  const deps = {
    withTenantContext: jest.fn((_tenantId, next) => next()),
    getRoleByName: jest.fn().mockResolvedValue({
      permissions: { [PermissionTypes.NEXTCLOUD_EMAIL]: { USE: true, READ: true } },
    }),
    getEmailUrl: jest.fn().mockResolvedValue('https://cloud.example.com/apps/mail'),
    findCredential: jest
      .fn()
      .mockResolvedValue(JSON.stringify({ username: 'owner', appPassword: 'secret' })),
    saveCredential: jest.fn().mockResolvedValue(undefined),
    deleteCredential: jest.fn().mockResolvedValue(undefined),
    encrypt: jest.fn(async (value: string) => `encrypted:${value}`),
    decrypt: jest.fn(async (value: string) => value),
    request:
      request ??
      jest.fn(async (input: URL | RequestInfo) => {
        const url = new URL(input.toString());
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
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  };
  return { deps, handlers: createPersonalEmailHandlers(deps), req, res };
}

describe('personal Nextcloud email', () => {
  it('blocks personal email until verified owner binding is available', () => {
    const { deps, handlers, req, res } = setup();
    handlers.requireVerifiedOwnerBinding(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE',
    });
    expect(deps.request).not.toHaveBeenCalled();
    expect(deps.saveCredential).not.toHaveBeenCalled();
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
    await handlers.listMailboxes(req as never, res as never);
    expect(deps.findCredential).toHaveBeenCalledWith(
      actorId,
      'nextcloud-personal-email',
      'credentials',
    );
  });

  it('rejects insecure server configuration before transmitting credentials', async () => {
    const { deps, handlers, req, res } = setup();
    deps.getEmailUrl.mockResolvedValue('http://cloud.example.com/apps/mail');
    await handlers.connect(req as never, res as never);
    expect(deps.request).not.toHaveBeenCalled();
    expect(deps.saveCredential).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(502);
  });

  it('does not save credentials when a required value is missing', async () => {
    const { deps, handlers, req, res } = setup();
    req.body.appPassword = '';
    await handlers.connect(req as never, res as never);
    expect(deps.request).not.toHaveBeenCalled();
    expect(deps.saveCredential).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('does not treat an empty stored credential as a disconnected account', async () => {
    const { deps, handlers, req, res } = setup();
    deps.findCredential.mockResolvedValue('');
    await handlers.listMailboxes(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'PERSONAL_EMAIL_MAILBOXES_FAILED',
    });
    expect(deps.request).not.toHaveBeenCalled();
  });

  it('stores a credential only after verifying the owner mailbox', async () => {
    const { deps, handlers, req, res } = setup();
    await handlers.connect(req as never, res as never);
    expect(deps.encrypt).toHaveBeenCalledWith(JSON.stringify(req.body));
    expect(deps.saveCredential).toHaveBeenCalledWith(
      actorId,
      'nextcloud-personal-email',
      'credentials',
      `encrypted:${JSON.stringify(req.body)}`,
    );
    expect(res.json).toHaveBeenCalledWith({ connected: true, emailAddress: account.email });
  });

  it('does not save delegated-only mailbox credentials', async () => {
    const request = jest.fn(
      async () =>
        new Response(JSON.stringify([{ ...account, isDelegated: true }]), { status: 200 }),
    );
    const { deps, handlers, req, res } = setup(request);
    await handlers.connect(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(deps.saveCredential).not.toHaveBeenCalled();
  });

  it('does not accept an account when the provider omits ownership status', async () => {
    const request = jest.fn(
      async () =>
        new Response(JSON.stringify([{ accountId: account.accountId, email: account.email }]), {
          status: 200,
        }),
    );
    const { deps, handlers, req, res } = setup(request);
    await handlers.connect(req as never, res as never);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(deps.saveCredential).not.toHaveBeenCalled();
  });

  it('cancels an oversized provider response before saving credentials', async () => {
    let cancelled = false;
    const request = jest.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(2_000_001));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { status: 200 });
    });
    const { deps, handlers, req, res } = setup(request);
    await handlers.connect(req as never, res as never);
    expect(cancelled).toBe(true);
    expect(deps.saveCredential).not.toHaveBeenCalled();
  });

  it('cancels a response whose declared length exceeds the limit', async () => {
    let cancelled = false;
    const request = jest.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([123]));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-length': '2000001' },
      });
    });
    const { deps, handlers, req, res } = setup(request);
    await handlers.connect(req as never, res as never);
    expect(cancelled).toBe(true);
    expect(deps.saveCredential).not.toHaveBeenCalled();
  });

  it('lists only mailboxes belonging to the connected user account', async () => {
    const { handlers, req, res } = setup();
    await handlers.listMailboxes(req as never, res as never);
    expect(res.json).toHaveBeenCalledWith({
      emailAddress: account.email,
      mailboxes: [{ id: mailbox.databaseId, name: mailbox.name, specialRole: 'inbox' }],
    });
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
