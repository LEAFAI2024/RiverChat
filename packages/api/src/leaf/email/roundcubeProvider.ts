import type { PrivateDraftReservation } from '@librechat/data-schemas';
import type { RoundcubeReadSession } from './readTransport';
import type { PrivateEmailProviderInput } from './input';
import type { RoundcubeIdentity } from './identity';
import type { FileSnapshot } from './draftFiles';
import { buildPrivateDraftMime, PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';
import { createRoundcubeIdentityTransport } from './identityTransport';
import { verifyRoundcubeIdentity } from './identity';
import { createRoundcubeCookieJar } from './cookie';
import { loginRoundcube } from './login';

type Connection = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  secret: string;
  identity: RoundcubeIdentity;
};

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  /** Must use only the configured Roundcube origin and enforce upstream size and time limits. */
  readSession: (
    session: RoundcubeReadSession,
    input: PrivateEmailProviderInput,
  ) => Promise<{ value: unknown; setCookies: string[] }>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
  maxIdentityAttempts: number;
};

/** Creates a fresh isolated session per operation; the host must enforce account authorization. */
export function createRoundcubePrivateReadProvider(deps: Dependencies) {
  const requestIdentity = createRoundcubeIdentityTransport(deps);
  return async (connection: Connection, input: PrivateEmailProviderInput): Promise<unknown> => {
    if (connection.authMode !== 'password') throw new Error('EMAIL_AUTH_MODE_UNSUPPORTED');
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    try {
      const expected = connection.identity;
      const verifyIdentity = () =>
        verifyRoundcubeIdentity(expected, {
          ...jar,
          requestIdentity,
          maxAttempts: deps.maxIdentityAttempts,
        });
      await loginRoundcube(
        { username: expected.username, secret: connection.secret },
        { ...deps, jar, verifyIdentity },
      );
      const result = await deps.readSession({ ...jar, verifyIdentity }, input);
      jar.updateCookies(result.setCookies);
      await verifyIdentity();
      return result.value;
    } finally {
      await jar.clearCookies();
    }
  };
}

type DraftSourceDependencies = Omit<Dependencies, 'readSession'> & {
  readSession: (session: RoundcubeReadSession) => Promise<Buffer>;
  /** Host must freshly recheck actor, Project and mailbox at each boundary. */
  authorize: () => Promise<boolean>;
};

/** Binds the source read to the mailbox's verified provider identity and isolated cookie jar. */
export function createRoundcubePrivateDraftSourceProvider(deps: DraftSourceDependencies) {
  const requestIdentity = createRoundcubeIdentityTransport(deps);
  return async (connection: Connection): Promise<Buffer> => {
    const expected = Object.freeze({ ...connection.identity });
    const authMode = connection.authMode;
    const secret = connection.secret;
    const emailAddress = connection.emailAddress;
    const assertTarget = () => {
      const current = connection.identity;
      if (
        !current ||
        connection.authMode !== authMode ||
        connection.secret !== secret ||
        connection.emailAddress !== emailAddress ||
        current.username !== expected.username ||
        current.storageHost !== expected.storageHost ||
        current.storagePort !== expected.storagePort ||
        current.storageSecurity !== expected.storageSecurity
      )
        throw new Error('EMAIL_DRAFT_IDENTITY_CHANGED');
    };
    if (authMode !== 'password') throw new Error('EMAIL_AUTH_MODE_UNSUPPORTED');
    if ((await deps.authorize()) !== true) throw new Error('EMAIL_ACCESS_DENIED');
    assertTarget();
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    let snapshot: Buffer;
    try {
      const verifyIdentity = async () => {
        assertTarget();
        await verifyRoundcubeIdentity(expected, {
          ...jar,
          requestIdentity,
          maxAttempts: deps.maxIdentityAttempts,
        });
        assertTarget();
      };
      await loginRoundcube(
        { username: expected.username, secret },
        { ...deps, jar, verifyIdentity },
      );
      if ((await deps.authorize()) !== true) throw new Error('EMAIL_ACCESS_DENIED');
      assertTarget();
      const mime = await deps.readSession({ ...jar, verifyIdentity });
      assertTarget();
      if (!Buffer.isBuffer(mime) || mime.length === 0 || mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES)
        throw new Error('EMAIL_DRAFT_READ_UNAVAILABLE');
      snapshot = Buffer.from(mime);
      await verifyIdentity();
      if ((await deps.authorize()) !== true) throw new Error('EMAIL_ACCESS_DENIED');
      assertTarget();
    } finally {
      await jar.clearCookies();
    }
    assertTarget();
    if ((await deps.authorize()) !== true) throw new Error('EMAIL_ACCESS_DENIED');
    assertTarget();
    return snapshot;
  };
}

type Draft = {
  operationId: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  previous?: { uid: number; uidValidity: number };
  attachments?: FileSnapshot[];
};

type DraftDependencies = Omit<Dependencies, 'readSession'> & {
  /** Must enforce Drafts folder, previous version and APPENDUID at the provider. */
  saveSession: (
    session: RoundcubeReadSession,
    input: { mime: Buffer; reservation: PrivateDraftReservation; previous?: Draft['previous'] },
    beforeDispatch: () => Promise<void>,
    signal?: AbortSignal,
  ) => Promise<{ value: unknown; setCookies: string[] }>;
};

/** A failed or ambiguous dispatch must remain reserved by the caller's journal. */
export function createRoundcubePrivateDraftProvider(deps: DraftDependencies) {
  return async (
    connection: Connection,
    draft: Draft,
    beforeDispatch: () => Promise<void>,
    reservation: PrivateDraftReservation,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (connection.authMode !== 'password') throw new Error('EMAIL_AUTH_MODE_UNSUPPORTED');
    const mime = buildPrivateDraftMime({
      from: connection.emailAddress,
      to: draft.to,
      cc: draft.cc,
      subject: draft.subject,
      text: draft.text,
      operationId: draft.operationId,
      ...(draft.attachments
        ? {
            attachments: draft.attachments.map(({ filename, contentType, content }) => ({
              filename,
              contentType,
              content,
            })),
          }
        : {}),
    });
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    const fetch = (url: URL, init: RequestInit) =>
      deps.fetch(url, {
        ...init,
        signal:
          signal && init.signal ? AbortSignal.any([signal, init.signal]) : (signal ?? init.signal),
      });
    const requestIdentity = createRoundcubeIdentityTransport({ ...deps, fetch });
    try {
      const verifyIdentity = () =>
        verifyRoundcubeIdentity(connection.identity, {
          ...jar,
          requestIdentity,
          maxAttempts: deps.maxIdentityAttempts,
        });
      await loginRoundcube(
        { username: connection.identity.username, secret: connection.secret },
        { ...deps, fetch, jar, verifyIdentity, signal },
      );
      const result = await deps.saveSession(
        { ...jar, verifyIdentity },
        { mime, reservation, ...(draft.previous ? { previous: draft.previous } : {}) },
        beforeDispatch,
        signal,
      );
      jar.updateCookies(result.setCookies);
      await verifyIdentity();
      return result.value;
    } finally {
      await jar.clearCookies();
    }
  };
}
