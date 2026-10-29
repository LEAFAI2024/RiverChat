import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { NextFunction, Request, Response } from 'express';
import { getSafeErrorMetadata } from '~/utils/errors';

const AUTH_PLUGIN_KEY = 'nextcloud-personal-email';
const AUTH_FIELD = 'credentials';
const MAX_RESPONSE_BYTES = 2_000_000;

type ActorRequest = Request & {
  user?: {
    _id?: { toString(): string };
    tenantId?: string;
    role?: string;
  };
};

type Credentials = { username: string; appPassword: string };
type MailboxSummary = {
  databaseId: number;
  name: string;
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
  findCredential: (userId: string, pluginKey: string, authField: string) => Promise<string | null>;
  saveCredential: (
    userId: string,
    pluginKey: string,
    authField: string,
    value: string,
  ) => Promise<void>;
  deleteCredential: (userId: string, pluginKey: string, authField: string) => Promise<void>;
  encrypt: (value: string) => Promise<string>;
  decrypt: (value: string) => Promise<string>;
  request?: (input: URL | RequestInfo, init?: RequestInit) => Promise<globalThis.Response>;
  logError: (message: string, metadata?: ReturnType<typeof getSafeErrorMetadata>) => void;
}

function emailApiBase(emailUrl: string): URL {
  const configured = new URL(emailUrl);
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

export function createPersonalEmailHandlers(deps: PersonalEmailDeps): {
  noStore: (req: Request, res: Response, next: NextFunction) => void;
  tenantContext: (req: ActorRequest, res: Response, next: NextFunction) => unknown;
  checkAccess: (req: ActorRequest, res: Response, next: NextFunction) => Promise<unknown>;
  requireVerifiedOwnerBinding: (req: Request, res: Response) => unknown;
  connect: (req: ActorRequest, res: Response) => Promise<unknown>;
  disconnect: (req: ActorRequest, res: Response) => Promise<unknown>;
  listMailboxes: (req: ActorRequest, res: Response) => Promise<unknown>;
  listMessages: (req: ActorRequest, res: Response) => Promise<unknown>;
  getMessage: (req: ActorRequest, res: Response) => Promise<unknown>;
} {
  const request = deps.request ?? fetch;

  function requireVerifiedOwnerBinding(_req: Request, res: Response) {
    return res
      .status(503)
      .json({ success: false, error_code: 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE' });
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

  async function getCredentials(userId: string): Promise<Credentials | null> {
    const ciphertext = await deps.findCredential(userId, AUTH_PLUGIN_KEY, AUTH_FIELD);
    if (ciphertext === null) return null;
    return parseCredentials(await deps.decrypt(ciphertext));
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
      Array<{ accountId?: number; email?: string; isDelegated?: boolean }>
    >(emailUrl, credentials, 'accounts');
    const owned = accounts.filter(
      (account) =>
        account.isDelegated === false &&
        Number.isSafeInteger(account.accountId) &&
        typeof account.email === 'string',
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
          (item.specialRole != null &&
            typeof item.specialRole !== 'string' &&
            !(typeof item.specialRole === 'number' && item.specialRole === 0)),
      )
    ) {
      throw new Error('NEXTCLOUD_EMAIL_MAILBOXES_INVALID');
    }
    return { account, mailboxes: response.mailboxes };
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

  async function connect(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const appPassword = typeof req.body?.appPassword === 'string' ? req.body.appPassword : '';
    if (!username || username.length > 320 || !appPassword.trim() || appPassword.length > 512) {
      return res.status(400).json({ success: false, error_code: 'EMAIL_CREDENTIALS_REQUIRED' });
    }
    try {
      const emailUrl = await deps.getEmailUrl();
      if (!emailUrl)
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      const credentials = { username, appPassword };
      let account: Awaited<ReturnType<typeof resolveOwnedAccount>>;
      try {
        account = await resolveOwnedAccount(emailUrl, credentials);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED'
        ) {
          return res
            .status(409)
            .json({ success: false, error_code: 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED' });
        }
        throw error;
      }
      const encrypted = await deps.encrypt(JSON.stringify(credentials));
      await deps.saveCredential(userId, AUTH_PLUGIN_KEY, AUTH_FIELD, encrypted);
      return res.status(200).json({ connected: true, emailAddress: account.email });
    } catch (error) {
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_AUTH_FAILED') {
        return res.status(409).json({ success: false, error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' });
      }
      if (error instanceof Error && error.message === 'NEXTCLOUD_EMAIL_ACCESS_DENIED') {
        return res
          .status(403)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_ACCESS_DENIED' });
      }
      deps.logError('[personalEmail] Connection verification failed', getSafeErrorMetadata(error));
      return res
        .status(502)
        .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_CONNECTION_FAILED' });
    }
  }

  async function disconnect(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    try {
      await deps.deleteCredential(userId, AUTH_PLUGIN_KEY, AUTH_FIELD);
      return res.status(200).json({ connected: false });
    } catch (error) {
      deps.logError('[personalEmail] Disconnect failed', getSafeErrorMetadata(error));
      return res
        .status(500)
        .json({ success: false, error_code: 'PERSONAL_EMAIL_DISCONNECT_FAILED' });
    }
  }

  async function listMessages(req: ActorRequest, res: Response) {
    const userId = actorId(req, res);
    if (typeof userId !== 'string') return userId;
    const mailboxId = typeof req.query.mailboxId === 'string' ? req.query.mailboxId : '';
    if (!/^\d{1,12}$/.test(mailboxId)) {
      return res.status(400).json({ success: false, error_code: 'EMAIL_MAILBOX_CONTEXT_REQUIRED' });
    }
    try {
      const [emailUrl, credentials] = await Promise.all([
        deps.getEmailUrl(),
        getCredentials(userId),
      ]);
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
      const [emailUrl, credentials] = await Promise.all([
        deps.getEmailUrl(),
        getCredentials(userId),
      ]);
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
      const [emailUrl, credentials] = await Promise.all([
        deps.getEmailUrl(),
        getCredentials(userId),
      ]);
      if (!emailUrl)
        return res
          .status(503)
          .json({ success: false, error_code: 'NEXTCLOUD_EMAIL_URL_NOT_CONFIGURED' });
      if (!credentials)
        return res.status(409).json({ success: false, error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' });
      const { account, mailboxes } = await getOwnedMailboxes(emailUrl, credentials);
      return res.status(200).json({
        emailAddress: account.email,
        mailboxes: mailboxes.map(({ databaseId, name, specialRole }) => ({
          id: databaseId,
          name,
          specialRole: normalizeSpecialRole(specialRole),
        })),
      });
    } catch (error) {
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
    connect,
    disconnect,
    listMailboxes,
    listMessages,
    getMessage,
  };
}
