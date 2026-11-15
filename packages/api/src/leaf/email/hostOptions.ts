import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ConversationMethods, TenantContext } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { PrivateEmailDraftHost, PrivateEmailSendHost } from './hostTypes';
import type { createPrivateEmailSendGrantService } from './sendGrant';
import type { PrivateEmailActor, PrivateMailbox } from './private';
import type { createPrivateDraftGrantService } from './draftGrant';
import type { PrivateEmailConnectFailure } from './connectHttp';
import { createRoundcubePrivateReadProvider } from './roundcubeProvider';
import { createRoundcubeCredentialVerifier } from './verifyCredentials';
import { decodePrivateEmailCredentialKey } from './storageVerifier';
import { createPrivateEmailCredentialVault } from './credential';
import { createRoundcubeReadTransport } from './readTransport';
import { openPrivateEmailBundle } from './credentialBundle';

type Owner = { tenantId: string; userId: string };

/** Keep verified native content authority while selecting the Email identity tenant. */
export function createPrivateEmailOwnerRunner(storage: {
  getStore: () => TenantContext | undefined;
  run: <T>(context: TenantContext, operation: () => Promise<T>) => Promise<T>;
}) {
  return <T>(owner: Owner, operation: () => Promise<T>): Promise<T> =>
    storage.run(
      { ...storage.getStore(), tenantId: owner.tenantId, userId: owner.userId },
      operation,
    );
}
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

/** Preserve caller cancellation while enforcing the upstream network deadline. */
export function createRoundcubeDeadlineFetch(
  fetchImpl: (url: URL, init: RequestInit) => Promise<Response>,
  timeoutMs: number,
) {
  return (url: URL, init: RequestInit): Promise<Response> => {
    const deadline = AbortSignal.timeout(timeoutMs);
    return fetchImpl(url, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    });
  };
}
type ConversationPrivacySnapshot = {
  conversationId?: string;
  user?: string;
  tenantId?: string | null;
  /** Verified identity tenant of the scoped repository read, distinct from native storage. */
  ownerScopeTenantId?: string;
  chatProjectId?: string | null;
  privateEmailProtected?: boolean;
  workspaceRole?: string | null;
  isTemporary?: boolean;
  expiredAt?: Date | string | null;
  subagentThread?: unknown;
};
type OwnerPrivateConversationScope = {
  tenantId: string;
  userId: string;
  projectId: string | null;
  conversationId: string;
};

type MailboxRepository = {
  withReviewFence?: <T>(owner: Owner, operation: () => Promise<T>) => Promise<T>;
  readReviewMode?: (
    owner: Owner,
    mailboxId: string,
  ) => Promise<'risk_policy' | 'manual_review' | null>;
  writeReviewMode?: (
    owner: Owner,
    mailboxId: string,
    mode: 'risk_policy' | 'manual_review',
  ) => Promise<boolean>;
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
  /** Trusted data-layer creator; never populated from request or model arguments. */
  createConversation?: ConversationMethods['createPrivateEmailConversation'];
  /** Must explicitly select the private Email marker; a missing marker denies access. */
  getConversation?: (
    userId: string,
    conversationId: string,
  ) => Promise<ConversationPrivacySnapshot | null>;
  hasConversationShare?: (userId: string, conversationId: string) => Promise<boolean | null>;
  /** True requires durable classification and a verified fence against concurrent sharing. */
  protectPrivateEmailConversation?: (scope: OwnerPrivateConversationScope) => Promise<boolean>;
  /** Trusted host checks must resolve current Email USE+READ and Project membership. */
  canReadAiEmail?: (actor: PrivateEmailActor) => Promise<boolean>;
  isAiProjectAllowed?: (actor: PrivateEmailActor) => Promise<boolean>;
  /** Server-owned grant service; its consumer must atomically enforce current authorization. */
  draftGrant?: Pick<ReturnType<typeof createPrivateDraftGrantService>, 'consumeHashes'>;
  sendGrant?: Pick<ReturnType<typeof createPrivateEmailSendGrantService>, 'consumeHashes'>;
  draftRequest?: PrivateEmailDraftHost;
  sendRequest?: PrivateEmailSendHost;
  newMailboxId: () => string;
  requireCsrf: RequestHandler;
  reportConnectFailure: (failure: PrivateEmailConnectFailure) => void;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
};

export type PrivateEmailHostOptions = {
  withReviewFence?: <T>(owner: Owner, operation: () => Promise<T>) => Promise<T>;
  readReviewMode?: (
    owner: Owner,
    mailboxId: string,
  ) => Promise<'risk_policy' | 'manual_review' | null>;
  writeReviewMode?: (
    owner: Owner,
    mailboxId: string,
    mode: 'risk_policy' | 'manual_review',
  ) => Promise<boolean>;
  createConversation?: ConversationMethods['createPrivateEmailConversation'];
  admissionKey?: Buffer;
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  signInBridgeKey: Buffer;
  sourceReferenceKey: Buffer;
  draftBridge?: {
    bridgeKey: Buffer;
    consume: ReturnType<typeof createPrivateDraftGrantService>['consumeHashes'];
  };
  sendBridge?: {
    bridgeKey: Buffer;
    consume: ReturnType<typeof createPrivateEmailSendGrantService>['consumeHashes'];
  };
  draftRequest?: PrivateEmailDraftHost;
  sendRequest?: PrivateEmailSendHost;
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
  isOwnerPrivateConversation?: (scope: OwnerPrivateConversationScope) => Promise<boolean>;
  isOwnerEmailConversation?: (scope: OwnerPrivateConversationScope) => Promise<boolean>;
  protectConversation?: (scope: OwnerPrivateConversationScope) => Promise<boolean>;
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

  const credentialKey = decodePrivateEmailCredentialKey(encodedKey);
  const vault = createPrivateEmailCredentialVault(credentialKey);
  const sourceReferenceKey = Buffer.from(
    hkdfSync('sha256', credentialKey, '', 'leaf-email-source-reference-v1', 32),
  );
  const admissionKey = Buffer.from(
    hkdfSync('sha256', credentialKey, '', 'leaf-email-first-turn-admission-v1', 32),
  );
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const fetchRoundcube = createRoundcubeDeadlineFetch(fetchImpl, 20_000);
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
  const getConversation = deps.getConversation;
  const hasConversationShare = deps.hasConversationShare;
  const checkOwnerConversation =
    getConversation && hasConversationShare
      ? async (scope: OwnerPrivateConversationScope, protectedOnly: boolean): Promise<boolean> => {
          const [conversation, isShared] = await withOwner(
            { tenantId: scope.tenantId, userId: scope.userId },
            () =>
              Promise.all([
                getConversation(scope.userId, scope.conversationId),
                hasConversationShare(scope.userId, scope.conversationId),
              ]),
          );
          if (!conversation || isShared !== false) return false;
          const expiration = conversation.expiredAt;
          const expirationTime = expiration == null ? null : new Date(expiration).getTime();
          return (
            conversation.conversationId === scope.conversationId &&
            conversation.user === scope.userId &&
            (conversation.tenantId === scope.tenantId ||
              (conversation.tenantId === undefined &&
                conversation.ownerScopeTenantId === scope.tenantId)) &&
            (conversation.chatProjectId ?? null) === scope.projectId &&
            (!protectedOnly || conversation.privateEmailProtected === true) &&
            (conversation.workspaceRole === null ||
              (typeof conversation.workspaceRole === 'string' &&
                conversation.workspaceRole !== 'master')) &&
            conversation.isTemporary !== true &&
            conversation.subagentThread == null &&
            (expirationTime === null ||
              (Number.isFinite(expirationTime) && expirationTime > Date.now()))
          );
        }
      : undefined;
  const isOwnerPrivateConversation = checkOwnerConversation
    ? (scope: OwnerPrivateConversationScope) => checkOwnerConversation(scope, true)
    : undefined;
  const isOwnerEmailConversation = checkOwnerConversation
    ? (scope: OwnerPrivateConversationScope) => checkOwnerConversation(scope, false)
    : undefined;
  const protectPrivateEmailConversation = deps.protectPrivateEmailConversation;
  const protectConversation =
    isOwnerPrivateConversation && protectPrivateEmailConversation
      ? async (scope: OwnerPrivateConversationScope): Promise<boolean> => {
          if (!(await isOwnerEmailConversation?.(scope))) return false;
          if (
            !(await withOwner({ tenantId: scope.tenantId, userId: scope.userId }, () =>
              protectPrivateEmailConversation(scope),
            ))
          )
            return false;
          return isOwnerPrivateConversation(scope);
        }
      : undefined;

  return {
    vault,
    admissionKey,
    ...(deps.createConversation && {
      createConversation: (scope) =>
        deps.runAsOwner({ tenantId: scope.tenantId, userId: scope.userId }, () => {
          const create = deps.createConversation;
          if (!create) throw new Error('EMAIL_PRIVATE_CONVERSATION_CREATOR_UNAVAILABLE');
          return create(scope);
        }),
    }),
    signInBridgeKey,
    sourceReferenceKey,
    ...(deps.draftGrant && {
      draftBridge: { bridgeKey: signInBridgeKey, consume: deps.draftGrant.consumeHashes },
    }),
    ...(deps.sendGrant && {
      sendBridge: { bridgeKey: signInBridgeKey, consume: deps.sendGrant.consumeHashes },
    }),
    ...(deps.draftRequest && { draftRequest: deps.draftRequest }),
    ...(deps.sendRequest && { sendRequest: deps.sendRequest }),
    maxPasswordBytes: 4096,
    maxBodyBytes: 8192,
    maxResponseBytes: 1024 * 1024,
    requireCsrf: deps.requireCsrf,
    reportConnectFailure: deps.reportConnectFailure,
    canConnect: async (actor: PrivateEmailActor) => actor.surface === 'human',
    canReadEmail: async (actor: PrivateEmailActor) =>
      actor.surface === 'human' ||
      (actor.surface === 'ai' &&
        (actor.projectId === null || typeof actor.projectId === 'string') &&
        typeof actor.conversationId === 'string' &&
        (await deps.canReadAiEmail?.(actor)) === true),
    isProjectAllowed: async (actor: PrivateEmailActor) =>
      (actor.surface === 'human' && actor.projectId === null) ||
      (actor.surface === 'ai' &&
        (actor.projectId === null ||
          (typeof actor.projectId === 'string' && actor.projectId.trim() !== '')) &&
        typeof actor.conversationId === 'string' &&
        actor.conversationId.trim() !== '' &&
        (await deps.isAiProjectAllowed?.(actor)) === true),
    isPrivateContext: async (actor: PrivateEmailActor) => {
      if (actor.surface === 'human') return actor.projectId === null;
      if (
        actor.surface !== 'ai' ||
        (actor.projectId !== null && typeof actor.projectId !== 'string') ||
        typeof actor.conversationId !== 'string' ||
        !isOwnerPrivateConversation
      )
        return false;
      return isOwnerPrivateConversation({
        tenantId: actor.tenantId,
        userId: actor.userId,
        projectId: actor.projectId,
        conversationId: actor.conversationId,
      });
    },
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
    ...(deps.privateMailboxes.readReviewMode &&
      deps.privateMailboxes.writeReviewMode &&
      deps.privateMailboxes.withReviewFence && {
        withReviewFence: <T>(owner: Owner, operation: () => Promise<T>) =>
          withOwner(owner, () => deps.privateMailboxes.withReviewFence!(owner, operation)),
        readReviewMode: (owner: Owner, mailboxId: string) =>
          withOwner(owner, () => deps.privateMailboxes.readReviewMode!(owner, mailboxId)),
        writeReviewMode: (owner: Owner, mailboxId: string, mode: 'risk_policy' | 'manual_review') =>
          withOwner(owner, () => deps.privateMailboxes.writeReviewMode!(owner, mailboxId, mode)),
      }),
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
    isOwnerPrivateConversation,
    isOwnerEmailConversation,
    protectConversation,
    selectMailbox: async (request: Request) => {
      const mailboxId = request.get('X-Leaf-Private-Mailbox-Id');
      if (!mailboxId || !/^[a-f0-9]{24}$/.test(mailboxId)) {
        throw new Error('EMAIL_MAILBOX_SELECTION_REQUIRED');
      }
      return mailboxId;
    },
  };
}
