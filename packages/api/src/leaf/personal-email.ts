import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { NextFunction, Request, Response } from 'express';
import { getSafeErrorMetadata } from '~/utils/errors';

const MAX_RESPONSE_BYTES = 2_000_000;

type ActorRequest = Request & {
  user?: {
    _id?: { toString(): string };
    tenantId?: string;
    role?: string;
  };
  personalEmail?: { emailUrl: string; credentials: Credentials };
};

type Credentials = { username: string; appPassword: string };
type MailboxSummary = {
  databaseId: number;
  name: string;
  shared: boolean;
  specialRole?: string | number | null;
};
type MessageSummary = {
  id: number;
  subject: string;
  from: Array<{ label?: string; email?: string }>;
  sentAt: number;
  preview?: string;
};

export interface PersonalEmailDeps {
  withTenantContext: (tenantId: string, next: NextFunction) => unknown;
  getRoleByName: (roleName: string) => Promise<{
    permissions?: Partial<Record<PermissionTypes, Partial<Record<Permissions, boolean>>>>;
  } | null>;
  getEmailUrl: () => Promise<string | undefined>;
  findBinding: (tenantId: string, ownerId: string) => Promise<{
    serverKey: string;
    nextcloudUserId: string;
    encryptedCredential: string;
  } | null>;
  decrypt: (value: string) => Promise<string>;
  request?: (input: URL | RequestInfo, init?: RequestInit) => Promise<globalThis.Response>;
  logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
}

function emailApiBase(emailUrl: string): URL {
  let configured: URL;
  try {
    configured = new URL(emailUrl);
  } catch {
    throw new Error('NEXTCLOUD_EMAIL_URL_INVALID');
  }
  if (
    configured.protocol !== 'https:' ||
    configured.username ||
    configured.password ||
    configured.search ||
    configured.hash
  ) {
    throw new Error('NEXTCLOUD_EMAIL_URL_INVALID');
  }
  const pathname = configured.pathname.replace(/\/+$/, '');
  const appPath = pathname.match(/(?:\/index\.php)?\/apps\/mail$/);
  const basePath = appPath ? pathname.slice(0, appPath.index) : pathname;
  configured.pathname = `${basePath}/index.php/apps/mail/api`.replace(/\/{2,}/g, '/');
  configured.search = '';
  configured.hash = '';
  return configured;
}

function parseCredentials(value: string): Credentials {
  const parsed: unknown = JSON.parse(value);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('username' in parsed) ||
    typeof parsed.username !== 'string' ||
    !parsed.username.trim() ||
    !('appPassword' in parsed) ||
    typeof parsed.appPassword !== 'string' ||
    !parsed.appPassword.trim()
  ) {
    throw new Error('PERSONAL_EMAIL_CREDENTIALS_INVALID');
  }
  return { username: parsed.username, appPassword: parsed.appPassword };
}

function encodeBasicAuth(credentials: Credentials): string {
  return `Basic ${Buffer.from(`${credentials.username}:${credentials.appPassword}`, 'utf8').toString('base64')}`;
}

async function readBoundedBody(response: globalThis.Response): Promise<string> {
  if (!response.body) throw new Error('NEXTCLOUD_EMAIL_RESPONSE_INVALID');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('NEXTCLOUD_EMAIL_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('NEXTCLOUD_EMAIL_RESPONSE_INVALID');
  }
}

/** Resolve the authenticated Nextcloud user ID, which may differ from the login name. */
export async function verifyPersonalEmailIdentity(
  emailUrl: string,
  credentials: Credentials,
  expectedUserId: string,
  request: (input: URL | RequestInfo, init?: RequestInit) => Promise<globalThis.Response>,
): Promise<string> {
  if (!expectedUserId.trim() || expectedUserId !== expectedUserId.trim()) {
    throw new Error('PERSONAL_EMAIL_OWNER_ID_REQUIRED');
  }
  const url = emailApiBase(emailUrl);
  url.pathname = `${url.pathname.slice(0, -'/index.php/apps/mail/api'.length)}/ocs/v1.php/cloud/user`;
  url.searchParams.set('format', 'json');
  const response = await request(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'OCS-APIRequest': 'true',
      Authorization: encodeBasicAuth(credentials),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(response.status === 401 ? 'NEXTCLOUD_EMAIL_AUTH_FAILED' : 'NEXTCLOUD_EMAIL_ACCESS_DENIED');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('PERSONAL_EMAIL_IDENTITY_VERIFICATION_FAILED');
  }
  let body: string;
  try {
    body = await readBoundedBody(response);
  } catch (error) {
    if (error instanceof Error && (error.message === 'NEXTCLOUD_EMAIL_RESPONSE_INVALID' || error.message === 'NEXTCLOUD_EMAIL_RESPONSE_TOO_LARGE')) {
      throw error;
    }
    throw new Error('PERSONAL_EMAIL_IDENTITY_READ_FAILED');
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error('PERSONAL_EMAIL_IDENTITY_RESPONSE_INVALID');
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    !('ocs' in data) ||
    typeof data.ocs !== 'object' ||
    data.ocs === null ||
    !('meta' in data.ocs) ||
    typeof data.ocs.meta !== 'object' ||
    data.ocs.meta === null ||
    !('status' in data.ocs.meta) ||
    data.ocs.meta.status !== 'ok' ||
    !('statuscode' in data.ocs.meta) ||
    data.ocs.meta.statuscode !== 100 ||
    !('data' in data.ocs) ||
    typeof data.ocs.data !== 'object' ||
    data.ocs.data === null ||
    !('id' in data.ocs.data) ||
    typeof data.ocs.data.id !== 'string' ||
    !data.ocs.data.id.trim() ||
    data.ocs.data.id !== data.ocs.data.id.trim()
  ) {
    throw new Error('PERSONAL_EMAIL_IDENTITY_RESPONSE_INVALID');
  }
  if (data.ocs.data.id !== expectedUserId) {
    throw new Error('PERSONAL_EMAIL_OWNER_MISMATCH');
  }
  return data.ocs.data.id;
}

export interface PersonalEmailOwnerDeps {
  getEmailUrl: () => Promise<string | undefined>;
  findOwnerById: (ownerId: string) => Promise<{ tenantId?: string } | null>;
  encrypt: (value: string) => Promise<string>;
  request: (input: URL | RequestInfo, init?: RequestInit) => Promise<globalThis.Response>;
  /** Must atomically enforce uniqueness for the server/user and tenant/owner pairs. */
  assign: (binding: {
    tenantId: string;
    ownerId: string;
    serverKey: string;
    nextcloudUserId: string;
    encryptedCredential: string;
  }) => Promise<'created' | 'conflict'>;
}

export async function assignPersonalEmailOwner(
  deps: PersonalEmailOwnerDeps,
  input: {
    tenantId: string;
    ownerId: string;
    nextcloudUserId: string;
    username: string;
    appPassword: string;
  },
): Promise<{ ok: true } | { ok: false; code: 'OWNER_NOT_FOUND' | 'BINDING_CONFLICT' }> {
  const { tenantId, ownerId, nextcloudUserId, username, appPassword } = input;
  if (
    !tenantId.trim() ||
    tenantId !== tenantId.trim() ||
    !ownerId.trim() ||
    ownerId !== ownerId.trim() ||
    !nextcloudUserId.trim() ||
    nextcloudUserId !== nextcloudUserId.trim() ||
    !username.trim() ||
    username !== username.trim() ||
    !appPassword.trim() ||
    username.length > 320 ||
    appPassword.length > 512
  ) {
    throw new Error('PERSONAL_EMAIL_BINDING_INPUT_INVALID');
  }
  const owner = await deps.findOwnerById(ownerId);
  if (!owner || owner.tenantId !== tenantId) {
    return { ok: false, code: 'OWNER_NOT_FOUND' };
  }
  const emailUrl = await deps.getEmailUrl();
  if (!emailUrl) throw new Error('NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED');
  const serverKey = emailApiBase(emailUrl).toString();
  const credentials = { username, appPassword };
  await verifyPersonalEmailIdentity(emailUrl, credentials, nextcloudUserId, deps.request);
  const encryptedCredential = await deps.encrypt(JSON.stringify(credentials));
  if (!encryptedCredential) throw new Error('PERSONAL_EMAIL_ENCRYPTION_FAILED');
  const result = await deps.assign({
    tenantId,
    ownerId,
    serverKey,
    nextcloudUserId,
    encryptedCredential,
  });
  if (result === 'conflict') return { ok: false, code: 'BINDING_CONFLICT' };
  if (result !== 'created') throw new Error('PERSONAL_EMAIL_BINDING_RESULT_INVALID');
  return { ok: true };
}

export function createAdminPersonalEmailHandler(
  deps: PersonalEmailOwnerDeps & {
    logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
  },
): (req: ActorRequest, res: Response) => Promise<Response> {
  return async (req: ActorRequest, res: Response) => {
    const tenantId = req.user?.tenantId;
    if (!tenantId?.trim() || !req.user?._id) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    const body = req.body;
    if (
      typeof body !== 'object' ||
      body === null ||
      typeof body.ownerId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(body.ownerId) ||
      typeof body.nextcloudUserId !== 'string' ||
      typeof body.username !== 'string' ||
      typeof body.appPassword !== 'string'
    ) {
      return res
        .status(400)
        .json({ success: false, error_code: 'PERSONAL_EMAIL_BINDING_INPUT_INVALID' });
    }
    try {
      const trace = async <T>(stage: string, operation: () => Promise<T>): Promise<T> => {
        try {
          return await operation();
        } catch (error) {
          deps.logError(`[personalEmail] Assignment stage failed: ${stage}`);
          throw error;
        }
      };
      const result = await assignPersonalEmailOwner({
        ...deps,
        findOwnerById: (id) => trace('owner lookup', () => deps.findOwnerById(id)),
        getEmailUrl: () => trace('configuration lookup', () => deps.getEmailUrl()),
        encrypt: (value) => trace('credential encryption', () => deps.encrypt(value)),
        assign: (binding) => trace('binding storage', () => deps.assign(binding)),
        request: (url, init) => trace('Nextcloud request', async () => {
          const response = await deps.request(url, init);
          if (!response.ok) {
            deps.logError(`[personalEmail] Nextcloud identity HTTP status: ${response.status}`);
          }
          return response;
        }),
      }, {
        tenantId,
        ownerId: body.ownerId.toLowerCase(),
        nextcloudUserId: body.nextcloudUserId,
        username: body.username,
        appPassword: body.appPassword,
      });
      if (!result.ok) return res.status(409).json({ success: false, error_code: result.code });
      return res.status(201).json({ success: true });
    } catch (error) {
      if (error instanceof Error && error.message === 'PERSONAL_EMAIL_BINDING_INPUT_INVALID') {
        return res.status(400).json({ success: false, error_code: error.message });
      }
      if (error instanceof Error && error.message === 'PERSONAL_EMAIL_OWNER_MISMATCH') {
        return res.status(409).json({ success: false, error_code: error.message });
      }
      const safeCodes = new Set([
        'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED', 'NEXTCLOUD_EMAIL_URL_INVALID',
        'NEXTCLOUD_EMAIL_AUTH_FAILED', 'NEXTCLOUD_EMAIL_ACCESS_DENIED',
        'PERSONAL_EMAIL_IDENTITY_VERIFICATION_FAILED', 'PERSONAL_EMAIL_IDENTITY_RESPONSE_INVALID',
        'PERSONAL_EMAIL_IDENTITY_READ_FAILED',
        'NEXTCLOUD_EMAIL_RESPONSE_INVALID', 'NEXTCLOUD_EMAIL_RESPONSE_TOO_LARGE',
        'PERSONAL_EMAIL_ENCRYPTION_FAILED', 'PERSONAL_EMAIL_BINDING_RESULT_INVALID',
      ]);
      if (error instanceof Error && safeCodes.has(error.message)) {
        deps.logError(`[personalEmail] Assignment diagnostic: ${error.message}`);
      }
      deps.logError('[personalEmail] Owner assignment failed', getSafeErrorMetadata(error));
      return res
        .status(502)
        .json({ success: false, error_code: 'PERSONAL_EMAIL_ASSIGNMENT_FAILED' });
    }
  };
}

export function createAdminPersonalEmailRemoveHandler(deps: {
  remove: (tenantId: string, ownerId: string, nextcloudUserId: string) => Promise<boolean>;
  logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
}): (req: ActorRequest, res: Response) => Promise<Response> {
  return async (req: ActorRequest, res: Response) => {
    const tenantId = req.user?.tenantId;
    if (!tenantId?.trim() || !req.user?._id) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    const { ownerId, nextcloudUserId } = req.body ?? {};
    if (typeof ownerId !== 'string' || !/^[a-f\d]{24}$/i.test(ownerId) ||
      typeof nextcloudUserId !== 'string' || !nextcloudUserId.trim() || nextcloudUserId !== nextcloudUserId.trim()) {
      return res.status(400).json({ success: false, error_code: 'PERSONAL_EMAIL_BINDING_INPUT_INVALID' });
    }
    try {
      if (!(await deps.remove(tenantId, ownerId.toLowerCase(), nextcloudUserId))) {
        return res.status(404).json({ success: false, error_code: 'PERSONAL_EMAIL_BINDING_NOT_FOUND' });
      }
      return res.status(200).json({ success: true });
    } catch (error) {
      deps.logError('[personalEmail] Owner removal failed', getSafeErrorMetadata(error));
      return res.status(502).json({ success: false, error_code: 'PERSONAL_EMAIL_REMOVAL_FAILED' });
    }
  };
}

export function createPersonalEmailHandlers(deps: PersonalEmailDeps): {
  noStore: (req: Request, res: Response, next: NextFunction) => void;
  tenantContext: (req: ActorRequest, res: Response, next: NextFunction) => unknown;
  checkAccess: (req: ActorRequest, res: Response, next: NextFunction) => Promise<unknown>;
  requireVerifiedOwnerBinding: (req: ActorRequest, res: Response, next: NextFunction) => Promise<unknown>;
  listMailboxes: (req: ActorRequest, res: Response) => Promise<unknown>;
  listMessages: (req: ActorRequest, res: Response) => Promise<unknown>;
  getMessage: (req: ActorRequest, res: Response) => Promise<unknown>;
} {
  const request = deps.request ?? fetch;

  async function requireVerifiedOwnerBinding(req: ActorRequest, res: Response, next: NextFunction) {
    const tenantId = req.user?.tenantId;
    const ownerId = req.user?._id?.toString();
    if (!tenantId?.trim() || !ownerId?.trim()) {
      return res.status(403).json({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_REQUIRED' });
    }
    try {
      const [emailUrl, binding] = await Promise.all([deps.getEmailUrl(), deps.findBinding(tenantId, ownerId)]);
      if (!emailUrl) return res.status(503).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      if (!binding) return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' });
      if (emailApiBase(emailUrl).toString() !== binding.serverKey) {
        return res.status(403).json({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_MISMATCH' });
      }
      const credentials = parseCredentials(await deps.decrypt(binding.encryptedCredential));
      await verifyPersonalEmailIdentity(emailUrl, credentials, binding.nextcloudUserId, request);
      req.personalEmail = { emailUrl, credentials };
      return next();
    } catch (error) {
      if (error instanceof Error && error.message === 'PERSONAL_EMAIL_OWNER_MISMATCH') {
        return res.status(403).json({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_MISMATCH' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
        return res.status(409).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
        return res.status(403).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED' });
      }
      deps.logError('[personalEmail] Owner verification failed', getSafeErrorMetadata(error));
      return res.status(502).json({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_VERIFICATION_FAILED' });
    }
  }

  function noStore(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }

  function tenantContext(req: ActorRequest, res: Response, next: NextFunction) {
    const tenantId = req.user?.tenantId;
    if (!tenantId?.trim()) {
      return res.status(403).json({ success: false, error_code: 'TENANT_CONTEXT_REQUIRED' });
    }
    return deps.withTenantContext(tenantId, next);
  }

  async function checkAccess(req: ActorRequest, res: Response, next: NextFunction) {
    const roleName = req.user?.role;
    if (!roleName?.trim()) {
      return res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' });
    }
    try {
      const role = await deps.getRoleByName(roleName);
      const permission = role?.permissions?.[PermissionTypes.NEXTCLOUD_EMAIL];
      if (permission?.[Permissions.USE] === true && permission[Permissions.READ] === true) {
        return next();
      }
      return res.status(403).json({ success: false, error_code: 'EMAIL_ACCESS_DENIED' });
    } catch (error) {
      deps.logError('[personalEmail] Role lookup failed', getSafeErrorMetadata(error));
      return res.status(500).json({ success: false, error_code: 'EMAIL_ROLE_LOOKUP_FAILED' });
    }
  }

  async function nextcloudRequest<T>(
    emailUrl: string,
    credentials: Credentials,
    path: string,
    query?: Record<string, string>,
  ): Promise<T> {
    const url = emailApiBase(emailUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const response = await request(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'OCS-APIRequest': 'true',
        Authorization: encodeBasicAuth(credentials),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('NEXTCLOUD_EMAIL_AUTH_FAILED');
    }
    if (response.status === 403) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('NEXTCLOUD_EMAIL_ACCESS_DENIED');
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      throw new Error('NEXTCLOUD_EMAIL_RESPONSE_TOO_LARGE');
    }
    const body = await readBoundedBody(response);
    if (!response.ok) throw new Error('NEXTCLOUD_EMAIL_PROVIDER_FAILED');
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new Error('NEXTCLOUD_EMAIL_RESPONSE_INVALID');
    }
  }

  async function resolveOwnedAccount(emailUrl: string, credentials: Credentials) {
    const accounts = await nextcloudRequest<
      Array<{ accountId?: number; emailAddress?: string; isDelegated?: boolean }>
    >(emailUrl, credentials, 'accounts');
    if (!Array.isArray(accounts) || accounts.some((account) =>
      !account || typeof account.isDelegated !== 'boolean' ||
      (account.isDelegated === false && (!Number.isSafeInteger(account.accountId) || typeof account.emailAddress !== 'string' || !account.emailAddress.trim())),
    )) {
      throw new Error('PERSONAL_EMAIL_ACCOUNT_RESPONSE_INVALID');
    }
    const owned = accounts.filter(
      (account) =>
        account.isDelegated === false &&
        Number.isSafeInteger(account.accountId) &&
        typeof account.emailAddress === 'string',
    );
    if (owned.length !== 1) throw new Error('PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED');
    return owned[0];
  }

  async function getOwnedMailboxes(emailUrl: string, credentials: Credentials) {
    const account = await resolveOwnedAccount(emailUrl, credentials);
    const response = await nextcloudRequest<{ mailboxes?: MailboxSummary[] }>(
      emailUrl,
      credentials,
      'mailboxes',
      { accountId: String(account.accountId) },
    );
    if (
      !Array.isArray(response.mailboxes) ||
      response.mailboxes.some(
        (item) =>
          !Number.isSafeInteger(item.databaseId) ||
          typeof item.name !== 'string' ||
          typeof item.shared !== 'boolean' ||
          (item.specialRole != null &&
            typeof item.specialRole !== 'string' &&
            !(typeof item.specialRole === 'number' && item.specialRole === 0)),
      )
    ) {
      throw new Error('NEXTCLOUD_EMAIL_MAILBOXES_INVALID');
    }
    return { account, mailboxes: response.mailboxes.filter((mailbox) => !mailbox.shared) };
  }

  function normalizeSpecialRole(role: string | number | null | undefined): string | undefined {
    if (!role || typeof role !== 'string') return undefined;
    return role.replace(/^\\+/, '').toLowerCase();
  }

  function actorId(req: ActorRequest, res: Response): string | Response {
    const id = req.user?._id?.toString();
    return (
      id || res.status(401).json({ success: false, error_code: 'AUTHENTICATED_ACTOR_REQUIRED' })
    );
  }

  async function listMessages(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    const mailboxId = typeof req.query.mailboxId === 'string' ? req.query.mailboxId : '';
    if (!/^\d{1,12}$/.test(mailboxId)) {
      return res.status(400).json({ success: false, error_code: 'EMAIL_MAILBOX_CONTEXT_REQUIRED' });
    }
    try {
      const { emailUrl, credentials } = req.personalEmail ?? {};
      if (!emailUrl)
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      if (!credentials)
        return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' });
      const { mailboxes } = await getOwnedMailboxes(emailUrl, credentials);
      const selectedMailbox = mailboxes.find((mailbox) => String(mailbox.databaseId) === mailboxId);
      if (!selectedMailbox) {
        return res
          .status(403)
          .json({ success: false, error_code: 'PERSONAL_EMAIL_MAILBOX_ACCESS_DENIED' });
      }
      const payload = await nextcloudRequest<unknown>(emailUrl, credentials, 'messages', {
        mailboxId,
        limit: '50',
        view: 'singleton',
      });
      if (!Array.isArray(payload)) throw new Error('NEXTCLOUD_EMAIL_MESSAGES_INVALID');
      const messages = payload.map((message): MessageSummary => {
        if (
          typeof message !== 'object' ||
          message === null ||
          !('databaseId' in message) ||
          typeof message.databaseId !== 'number' ||
          !Number.isSafeInteger(message.databaseId) ||
          !('mailboxId' in message) ||
          message.mailboxId !== selectedMailbox.databaseId ||
          !('subject' in message) ||
          typeof message.subject !== 'string' ||
          !('from' in message) ||
          !Array.isArray(message.from) ||
          !message.from.every(
            (sender: unknown) =>
              typeof sender === 'object' &&
              sender !== null &&
              (!('label' in sender) || typeof sender.label === 'string') &&
              'email' in sender &&
              typeof sender.email === 'string',
          ) ||
          !('dateInt' in message) ||
          typeof message.dateInt !== 'number' ||
          !Number.isFinite(message.dateInt)
        ) {
          throw new Error('NEXTCLOUD_EMAIL_MESSAGE_FORMAT_INVALID');
        }
        const preview = 'previewText' in message ? message.previewText : undefined;
        return {
          id: message.databaseId,
          subject: message.subject,
          from: message.from,
          sentAt: message.dateInt,
          ...(typeof preview === 'string' ? { preview } : {}),
        };
      });
      return res.status(200).json({ messages });
    } catch (error) {
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
        return res.status(409).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
        return res
          .status(403)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED' });
      }
      deps.logError('[personalEmail] Message listing failed', getSafeErrorMetadata(error));
      return res.status(502).json({ success: false, error_code: 'PERSONAL_EMAIL_MESSAGES_FAILED' });
    }
  }

  async function getMessage(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    const mailboxId = typeof req.query.mailboxId === 'string' ? req.query.mailboxId : '';
    const messageId = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^\d{1,12}$/.test(mailboxId) || !/^\d{1,12}$/.test(messageId)) {
      return res.status(400).json({ success: false, error_code: 'EMAIL_MESSAGE_CONTEXT_INVALID' });
    }
    try {
      const { emailUrl, credentials } = req.personalEmail ?? {};
      if (!emailUrl)
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      if (!credentials)
        return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' });
      const { mailboxes } = await getOwnedMailboxes(emailUrl, credentials);
      if (!mailboxes.some((mailbox) => String(mailbox.databaseId) === mailboxId)) {
        return res
          .status(403)
          .json({ success: false, error_code: 'PERSONAL_EMAIL_MAILBOX_ACCESS_DENIED' });
      }
      const message = await nextcloudRequest<unknown>(
        emailUrl,
        credentials,
        `messages/${encodeURIComponent(messageId)}/body`,
      );
      if (
        typeof message !== 'object' ||
        message === null ||
        !('mailboxId' in message) ||
        message.mailboxId !== Number(mailboxId) ||
        !('body' in message) ||
        typeof message.body !== 'string'
      ) {
        return res
          .status(502)
          .json({ success: false, error_code: 'PERSONAL_EMAIL_MESSAGE_FORMAT_UNSUPPORTED' });
      }
      return res.status(200).json({ html: message.body });
    } catch (error) {
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
        return res.status(409).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
        return res
          .status(403)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED' });
      }
      deps.logError('[personalEmail] Message read failed', getSafeErrorMetadata(error));
      return res.status(502).json({ success: false, error_code: 'PERSONAL_EMAIL_MESSAGE_FAILED' });
    }
  }

  async function listMailboxes(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    try {
      const { emailUrl, credentials } = req.personalEmail ?? {};
      if (!emailUrl)
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      if (!credentials)
        return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' });
      const { account, mailboxes } = await getOwnedMailboxes(emailUrl, credentials);
      return res.status(200).json({
        emailAddress: account.emailAddress,
        mailboxes: mailboxes.map(({ databaseId, name, specialRole }) => ({
          id: databaseId,
          name,
          specialRole: normalizeSpecialRole(specialRole),
        })),
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED') {
        return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
        return res.status(409).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
        return res
          .status(403)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED' });
      }
      deps.logError('[personalEmail] Mailbox listing failed', getSafeErrorMetadata(error));
      return res
        .status(502)
        .json({ success: false, error_code: 'PERSONAL_EMAIL_MAILBOXES_FAILED' });
    }
  }

  return {
    noStore,
    tenantContext,
    checkAccess,
    requireVerifiedOwnerBinding,
    listMailboxes,
    listMessages,
    getMessage,
  };
}
