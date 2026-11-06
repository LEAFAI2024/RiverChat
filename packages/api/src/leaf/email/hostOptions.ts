import type { Request, RequestHandler } from 'express';
import type { PrivateEmailActor, PrivateMailbox } from './private';
import type { PrivateEmailConnectFailure } from './connectHttp';
import { createRoundcubePrivateReadProvider } from './roundcubeProvider';
import { createRoundcubeCredentialVerifier } from './verifyCredentials';
import { decodePrivateEmailCredentialKey } from './storageVerifier';
import { createPrivateEmailCredentialVault } from './credential';
import { createRoundcubeReadTransport } from './readTransport';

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
};

export type PrivateEmailHostDependencies = {
  roundcubeUrl?: string;
  credentialKey?: string;
  runAsOwner: <T>(owner: Owner, operation: () => Promise<T>) => Promise<T>;
  privateMailboxes: MailboxRepository;
  newMailboxId: () => string;
  requireCsrf: RequestHandler;
  reportConnectFailure: (failure: PrivateEmailConnectFailure) => void;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
};

export type PrivateEmailHostOptions = {
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  maxPasswordBytes: number;
  maxBodyBytes: number;
  maxResponseBytes: number;
  requireCsrf: RequestHandler;
  reportConnectFailure: (failure: PrivateEmailConnectFailure) => void;
  canConnect: (actor: PrivateEmailActor) => Promise<boolean>;
  canReadEmail: (actor: PrivateEmailActor) => Promise<boolean>;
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
};

/** Build host wiring from explicit deployment dependencies; no application singleton is read here. */
export function createPrivateEmailHostOptions(
  deps: PrivateEmailHostDependencies,
): PrivateEmailHostOptions | undefined {
  const baseUrl = deps.roundcubeUrl;
  const encodedKey = deps.credentialKey;
  if (!baseUrl && !encodedKey) return undefined;
  if (!baseUrl || !encodedKey) throw new Error('LEAF_EMAIL_CONFIGURATION_INCOMPLETE');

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
  const withOwner = <T>(owner: Owner, operation: () => Promise<T>) =>
    deps.runAsOwner(owner, operation);

  return {
    vault,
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
              active: mailbox.active,
              revision: mailbox.revision,
            }
          : null;
      }),
    listMailboxes: (owner: Owner) => withOwner(owner, () => deps.privateMailboxes.list(owner)),
    readCredential: (owner: Owner, mailboxId: string, revision: number) =>
      withOwner(owner, () => deps.privateMailboxes.readCredential(owner, mailboxId, revision)),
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
