import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { PrivateEmailActor, PrivateMailbox } from './private';
import type { PrivateEmailConnectFailure } from './connectHttp';
import { createRoundcubePrivateReadProvider } from './roundcubeProvider';
import { createRoundcubeCredentialVerifier } from './verifyCredentials';
import { decodePrivateEmailCredentialKey } from './storageVerifier';
import { createPrivateEmailCredentialVault } from './credential';
import { createRoundcubeReadTransport } from './readTransport';
import { openPrivateEmailBundle } from './credentialBundle';

type Owner = { tenantId: string; userId: string };
type Mailbox = {
  id: string;
  tenantId: string;
  ownerUserId: string;
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  active: boolean;
  revision: number;
};
type StoredCredential = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  sealedCredential: string;
  revision: number;
};

type MailboxRepository = {
  create: (
    owner: Owner,
    input: {
      id: string;
      emailAddress: string;
      authMode: 'password' | 'oauth2';
      sealedCredential: string;
    },
  ) => Promise<Mailbox>;
  find: (owner: Owner, mailboxId: string) => Promise<Mailbox | null>;
  list: (owner: Owner) => Promise<Mailbox[]>;
  readCredential: (
    owner: Owner,
    mailboxId: string,
    revision: number,
  ) => Promise<StoredCredential | null>;
  issueSignInTicket: (
    owner: Owner,
    mailboxId: string,
    revision: number,
    ticketHash: string,
    expiresAt: Date,
  ) => Promise<boolean>;
  consumeSignInTicket: (
    mailboxId: string,
    ticketHash: string,
    now: Date,
  ) => Promise<
    | (StoredCredential & {
        id: string;
        tenantId: string;
        ownerUserId: string;
        active: boolean;
      })
    | null
  >;
};

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const contentLength = response.headers.get('Content-Length');
  if (contentLength && Number(contentLength) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export type PrivateEmailHostDependencies = {
  roundcubeUrl?: string;
  credentialKey?: string;
  signInBridgeKey?: string;
  runAsOwner: <T>(owner: Owner, operation: () => Promise<T>) => Promise<T>;
  privateMailboxes: MailboxRepository;
  newMailboxId: () => string;
  requireCsrf: RequestHandler;
  reportConnectFailure: (failure: PrivateEmailConnectFailure) => void;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
};

export type PrivateEmailHostOptions = {
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  signInBridgeKey: Buffer;
  maxPasswordBytes: number;
  maxBodyBytes: number;
  maxResponseBytes: number;
  requireCsrf: RequestHandler;
  reportConnectFailure: (failure: PrivateEmailConnectFailure) => void;
  canConnect: (actor: PrivateEmailActor) => Promise<boolean>;
  canReadEmail: (actor: PrivateEmailActor) => Promise<boolean>;
  isSignInBridgeReady: () => Promise<boolean>;
  isProjectAllowed: (actor: PrivateEmailActor) => Promise<boolean>;
  isPrivateContext: (actor: PrivateEmailActor) => Promise<boolean>;
  verifyCredentials: ReturnType<typeof createRoundcubeCredentialVerifier>;
  newMailboxId: () => string;
  createMailbox: (
    owner: Owner,
    input: Parameters<MailboxRepository['create']>[1],
  ) => Promise<Mailbox>;
  findMailbox: (owner: Owner, mailboxId: string) => Promise<PrivateMailbox | null>;
  listMailboxes: (owner: Owner) => Promise<Mailbox[]>;
  readCredential: (
    owner: Owner,
    mailboxId: string,
    revision: number,
  ) => Promise<StoredCredential | null>;
  readProvider: ReturnType<typeof createRoundcubePrivateReadProvider>;
  selectMailbox: (request: Request) => Promise<string>;
  issueSignInTicket: (
    actor: PrivateEmailActor,
    mailboxId: string,
    readOnlyScope?: string,
  ) => Promise<{ ticket: string }>;
  redeemSignInTicket: (ticket: string) => Promise<{
    emailAddress: string;
    username: string;
    password: string;
    storageHost: string;
    storagePort: number;
    storageSecurity: 'ssl' | 'imaps' | 'tls';
  } | null>;
};

/** Build host wiring from explicit deployment dependencies; no application singleton is read here. */
export function createPrivateEmailHostOptions(
  deps: PrivateEmailHostDependencies,
): PrivateEmailHostOptions | undefined {
  const baseUrl = deps.roundcubeUrl;
  const encodedKey = deps.credentialKey;
  const encodedSignInBridgeKey = deps.signInBridgeKey;
  if (!baseUrl && !encodedKey && !encodedSignInBridgeKey) return undefined;
  if (!baseUrl || !encodedKey || !encodedSignInBridgeKey) {
    throw new Error('LEAF_EMAIL_CONFIGURATION_INCOMPLETE');
  }

  const signInBridgeKey = Buffer.from(encodedSignInBridgeKey, 'base64url');
  if (
    signInBridgeKey.length !== 32 ||
    signInBridgeKey.toString('base64url') !== encodedSignInBridgeKey
  ) {
    throw new Error('LEAF_EMAIL_SIGN_IN_BRIDGE_KEY_INVALID');
  }

  const vault = createPrivateEmailCredentialVault(decodePrivateEmailCredentialKey(encodedKey));
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const fetchRoundcube = (url: URL, init: RequestInit) =>
    fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const limits = {
    baseUrl,
    fetch: fetchRoundcube,
    maxBodyBytes: 1024 * 1024,
    maxCookieHeaderBytes: 16 * 1024,
  };
  const verifyCredentials = createRoundcubeCredentialVerifier({
    ...limits,
    maxIdentityAttempts: 3,
  });
  const readProvider = createRoundcubePrivateReadProvider({
    ...limits,
    readSession: createRoundcubeReadTransport(limits),
    maxIdentityAttempts: 3,
  });
  const isSignInBridgeReady = async () => {
    try {
      const url = new URL(baseUrl);
      url.searchParams.set('_task', 'login');
      url.searchParams.set('_action', 'plugin.riverchat_signin_status');
      const challenge = randomBytes(32).toString('base64url');
      url.searchParams.set('challenge', challenge);
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return false;
      const body = await readBoundedText(response, 512);
      if (!body) return false;
      const payload = JSON.parse(body);
      if (
        payload?.ready !== true ||
        payload?.version !== 1 ||
        payload?.challenge !== challenge ||
        typeof payload?.signature !== 'string' ||
        !/^[a-f0-9]{64}$/.test(payload.signature)
      ) {
        return false;
      }
      const hmacKey = Buffer.from(
        hkdfSync('sha256', signInBridgeKey, '', 'leaf-email-roundcube-bridge-v1/hmac', 32),
      );
      const expected = createHmac('sha256', hmacKey)
        .update(`GET\nriverchat_signin_status\n${challenge}\nready`)
        .digest();
      return timingSafeEqual(Buffer.from(payload.signature, 'hex'), expected);
    } catch {
      return false;
    }
  };
  const withOwner = <T>(owner: Owner, operation: () => Promise<T>) =>
    deps.runAsOwner(owner, operation);

  return {
    vault,
    signInBridgeKey,
    maxPasswordBytes: 4096,
    maxBodyBytes: 8192,
    maxResponseBytes: 1024 * 1024,
    requireCsrf: deps.requireCsrf,
    reportConnectFailure: deps.reportConnectFailure,
    canConnect: async (actor: PrivateEmailActor) => actor.surface === 'human',
    canReadEmail: async (actor: PrivateEmailActor) => actor.surface === 'human',
    isProjectAllowed: async (actor: PrivateEmailActor) =>
      actor.surface === 'human' && actor.projectId === null,
    isPrivateContext: async (actor: PrivateEmailActor) =>
      actor.surface === 'human' && actor.projectId === null,
    verifyCredentials,
    newMailboxId: deps.newMailboxId,
    createMailbox: (owner: Owner, input: Parameters<MailboxRepository['create']>[1]) =>
      withOwner(owner, () => deps.privateMailboxes.create(owner, input)),
    findMailbox: async (owner: Owner, mailboxId: string) =>
      withOwner(owner, async () => {
        const mailbox = await deps.privateMailboxes.find(owner, mailboxId);
        return mailbox
          ? {
              id: mailbox.id,
              tenantId: mailbox.tenantId,
              ownerUserId: mailbox.ownerUserId,
              emailAddress: mailbox.emailAddress,
              active: mailbox.active,
              revision: mailbox.revision,
            }
          : null;
      }),
    listMailboxes: (owner: Owner) => withOwner(owner, () => deps.privateMailboxes.list(owner)),
    readCredential: (owner: Owner, mailboxId: string, revision: number) =>
      withOwner(owner, () => deps.privateMailboxes.readCredential(owner, mailboxId, revision)),
    issueSignInTicket: async (
      actor: PrivateEmailActor,
      mailboxId: string,
      readOnlyScope?: string,
    ) => {
      if (!actor || actor.surface !== 'human' || actor.projectId !== null) {
        throw new Error('EMAIL_ACCESS_DENIED');
      }
      if (!(await isSignInBridgeReady())) throw new Error('EMAIL_SIGN_IN_UNAVAILABLE');
      const owner = { tenantId: actor.tenantId, userId: actor.userId };
      const mailbox = await withOwner(owner, () => deps.privateMailboxes.find(owner, mailboxId));
      if (
        !mailbox ||
        mailbox.active !== true ||
        mailbox.tenantId !== actor.tenantId ||
        mailbox.ownerUserId !== actor.userId ||
        !(await withOwner(owner, () =>
          deps.privateMailboxes.readCredential(owner, mailboxId, mailbox.revision),
        ))
      ) {
        throw new Error('EMAIL_ACCESS_DENIED');
      }
      const nonce = randomBytes(32).toString('base64url');
      // Bind the scope in storage so stripping it never creates an unrestricted ticket.
      const secret = readOnlyScope ? `${nonce}.${readOnlyScope}` : nonce;
      const expiresAt = new Date(Date.now() + 60_000);
      const ticketHash = createHash('sha256').update(secret, 'utf8').digest('hex');
      const stored = await withOwner(owner, () =>
        deps.privateMailboxes.issueSignInTicket(
          owner,
          mailboxId,
          mailbox.revision,
          ticketHash,
          expiresAt,
        ),
      );
      if (!stored) throw new Error('EMAIL_ACCESS_DENIED');
      return { ticket: `${mailboxId}.${secret}` };
    },
    isSignInBridgeReady,
    redeemSignInTicket: async (ticket: string) => {
      const parsed =
        /^(?<mailboxId>[a-f0-9]{24})\.(?<secret>[A-Za-z0-9_-]{43}(?:\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43})?)$/.exec(
          ticket,
        );
      if (!parsed?.groups) return null;
      const ticketHash = createHash('sha256').update(parsed.groups.secret, 'utf8').digest('hex');
      const consumed = await deps.privateMailboxes.consumeSignInTicket(
        parsed.groups.mailboxId,
        ticketHash,
        new Date(),
      );
      if (
        !consumed ||
        consumed.id !== parsed.groups.mailboxId ||
        consumed.active !== true ||
        consumed.revision < 1
      )
        return null;
      const bundle = openPrivateEmailBundle(
        vault,
        { tenantId: consumed.tenantId, userId: consumed.ownerUserId, mailboxId: consumed.id },
        consumed.sealedCredential,
      );
      return {
        emailAddress: bundle.emailAddress,
        username: bundle.identity.username,
        password: bundle.password,
        storageHost: bundle.identity.storageHost,
        storagePort: bundle.identity.storagePort,
        storageSecurity: bundle.identity.storageSecurity,
      };
    },
    readProvider,
    selectMailbox: async (request: Request) => {
      const mailboxId = request.get('X-Leaf-Private-Mailbox-Id');
      if (!mailboxId || !/^[a-f0-9]{24}$/.test(mailboxId)) {
        throw new Error('EMAIL_MAILBOX_SELECTION_REQUIRED');
      }
      return mailboxId;
    },
  };
}
