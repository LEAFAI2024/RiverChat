import { z } from 'zod';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  AuthContext,
  RefreshReason,
  VerifiedIdentity,
  MembershipVerifiedIdentity,
  IdentityFence,
} from '../foundation/types';
import type { LeafLoginAuthorityPort } from './authority-client';
import type { RefreshResult } from '../foundation/service';
import { FoundationError, requireId } from '../foundation/types';
import { LeafFoundation, hash } from '../foundation/service';
import { LeafLoginClient } from './client';

const protectedSession = z.union([
  z.object({ sessionId: z.string().length(64), leafToken: z.string().min(1) }).strict(),
  z
    .object({
      sessionId: z.string().length(64),
      authorityProof: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
]);

export function sessionDisplayNameFromVerifiedProfile(name: string): string | undefined {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 200 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed)
    ? trimmed
    : undefined;
}
interface BridgeRow {
  tenant_id: string;
  river_user_id: string;
  leaf_user_id: string;
  verified_name: string | null;
  protected_session: string;
  authority_protected_session: string | null;
  expires_at: Date;
}

export interface LoginBridgeOptions {
  pool: Pool;
  leasePool?: Pool;
  foundation: LeafFoundation;
  loginClient?: LeafLoginClient;
  authority?: LeafLoginAuthorityPort;
  tenantId: string;
  encryptionKey: Buffer;
  sessionTtlMs: number;
  provisionUser: (riverUserId: string, identity: VerifiedIdentity, client?: PoolClient) => Promise<void>;
}

export interface BridgeLoginResult {
  verifiedContext: AuthContext;
  riverUserId: string;
  sessionId: string;
  expiresAt: Date;
}

export interface LoginDeviceSession {
  id: string;
  createdAt: string | null;
  lastAttemptAt: string;
  expiresAt: string;
  channel: 'web';
  deploymentId?: string;
}

export const MAX_LEAF_SESSION_TTL_MS: number = 3 * 365 * 24 * 60 * 60 * 1000;
export const DEFAULT_LEAF_SESSION_TTL_MS: number = MAX_LEAF_SESSION_TTL_MS;

export function leafSessionTtlFromEnv(env: NodeJS.ProcessEnv): number {
  return env.LEAF_SESSION_TTL_MS === undefined
    ? DEFAULT_LEAF_SESSION_TTL_MS
    : Number(env.LEAF_SESSION_TTL_MS);
}

/** Separate from native authentication; both native user and bridge session are required. */
export class LeafLoginBridge {
  constructor(private readonly options: LoginBridgeOptions) {
    requireId(options.tenantId);
    if (
      Boolean(options.authority) === Boolean(options.loginClient) ||
      options.encryptionKey.length !== 32 ||
      !Number.isInteger(options.sessionTtlMs) ||
      options.sessionTtlMs < 60000 ||
      options.sessionTtlMs > MAX_LEAF_SESSION_TTL_MS
    ) {
      throw new FoundationError('INVALID_BRIDGE_CONFIGURATION');
    }
  }

  async bootstrap(): Promise<void> {
    await this.options.foundation.bootstrap();
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration',0))",
      );
      await connection.query(`
      CREATE TABLE IF NOT EXISTS leaf_foundation.login_bindings (
        tenant_id text NOT NULL, leaf_user_id text NOT NULL, river_user_id text NOT NULL,
        PRIMARY KEY (tenant_id,leaf_user_id), UNIQUE (tenant_id,river_user_id)
      );
      CREATE TABLE IF NOT EXISTS leaf_foundation.bridge_sessions (
        tenant_id text NOT NULL, river_user_id text NOT NULL, leaf_user_id text NOT NULL,
        session_hash text NOT NULL, protected_session text NOT NULL, verified_name text,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz, last_attempt_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id,session_hash),
        FOREIGN KEY (tenant_id,leaf_user_id) REFERENCES leaf_foundation.login_bindings
      );
      ALTER TABLE leaf_foundation.bridge_sessions ADD COLUMN IF NOT EXISTS verified_name text;
      ALTER TABLE leaf_foundation.bridge_sessions ADD COLUMN IF NOT EXISTS created_at timestamptz;
      ALTER TABLE leaf_foundation.bridge_sessions ADD COLUMN IF NOT EXISTS authority_protected_session text;
      CREATE INDEX IF NOT EXISTS leaf_login_email
        ON leaf_foundation.identities(tenant_id,lower(email));
      CREATE TABLE IF NOT EXISTS leaf_foundation.authority_login_attempts (
        tenant_id text NOT NULL, request_id uuid NOT NULL, input_hash text NOT NULL,
        previous_cookie_hash text NOT NULL, protected_previous_context text,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,request_id)
      );
      CREATE TABLE IF NOT EXISTS leaf_foundation.login_policy (
        tenant_id text PRIMARY KEY, max_devices integer NOT NULL CHECK(max_devices BETWEEN 1 AND 20),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE IF NOT EXISTS leaf_foundation.upstream_credentials (
        tenant_id text NOT NULL, leaf_user_id text NOT NULL, protected_credential text NOT NULL,
        source_session_hash text NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(tenant_id,leaf_user_id)
      );
      UPDATE leaf_foundation.bridge_sessions b SET created_at=a.created_at
      FROM (SELECT tenant_id,river_user_id,session_hash,min(occurred_at) AS created_at
        FROM leaf_foundation.audits WHERE event='login' GROUP BY 1,2,3) a
      WHERE b.created_at IS NULL AND b.tenant_id=a.tenant_id
        AND b.river_user_id=a.river_user_id AND b.session_hash=a.session_hash;
      INSERT INTO leaf_foundation.upstream_credentials
        (tenant_id,leaf_user_id,protected_credential,source_session_hash,updated_at)
      SELECT DISTINCT ON(b.tenant_id,b.leaf_user_id)
        b.tenant_id,b.leaf_user_id,b.protected_session,b.session_hash,b.created_at
      FROM leaf_foundation.bridge_sessions b
      JOIN leaf_foundation.sessions s USING(tenant_id,river_user_id,session_hash)
      WHERE b.revoked_at IS NULL AND s.revoked_at IS NULL
        AND b.expires_at>clock_timestamp() AND s.expires_at>clock_timestamp()
        AND b.created_at IS NOT NULL AND b.protected_session<>''
      ORDER BY b.tenant_id,b.leaf_user_id,b.created_at DESC,b.session_hash
      ON CONFLICT(tenant_id,leaf_user_id) DO NOTHING;
      CREATE INDEX IF NOT EXISTS leaf_bridge_daily ON leaf_foundation.bridge_sessions(last_attempt_at)
        WHERE revoked_at IS NULL;
    `);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private protect(sessionId: string, leafToken: string): string {
    return this.protectCredential(sessionId, { leafToken });
  }

  private protectCredential(
    sessionId: string,
    credential: { leafToken: string } | { authorityProof: string },
  ): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.options.encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify({ sessionId, ...credential }), 'utf8'),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
  }

  private unprotect(encoded: string): z.infer<typeof protectedSession> {
    try {
      const data = Buffer.from(encoded, 'base64');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.options.encryptionKey,
        data.subarray(0, 12),
      );
      decipher.setAuthTag(data.subarray(12, 28));
      const plaintext = Buffer.concat([
        decipher.update(data.subarray(28)),
        decipher.final(),
      ]).toString('utf8');
      return protectedSession.parse(JSON.parse(plaintext));
    } catch {
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    }
  }

  private directLoginClient(): LeafLoginClient {
    if (!this.options.loginClient || this.options.authority)
      throw new FoundationError('DIRECT_LOGIN_DISABLED');
    return this.options.loginClient;
  }

  private async boundLeafUserId(riverUserId: string): Promise<string> {
    const binding = await this.options.pool.query<{ leaf_user_id: string }>(
      'SELECT leaf_user_id FROM leaf_foundation.login_bindings WHERE tenant_id=$1 AND river_user_id=$2',
      [this.options.tenantId, riverUserId],
    );
    if (binding.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    return binding.rows[0].leaf_user_id;
  }

  private async localIdentityCredential(leafUserId: string): Promise<string> {
    const shared = await this.options.pool.query<{
      protected_credential: string;
      source_session_hash: string;
    }>(
      `SELECT protected_credential,source_session_hash FROM leaf_foundation.upstream_credentials
       WHERE tenant_id=$1 AND leaf_user_id=$2`,
      [this.options.tenantId, leafUserId],
    );
    if (shared.rows.length !== 1) throw new FoundationError('UPSTREAM_CREDENTIAL_UNAVAILABLE');
    const credential = this.unprotect(shared.rows[0].protected_credential);
    if (
      !('leafToken' in credential) ||
      hash(credential.sessionId) !== shared.rows[0].source_session_hash
    )
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    return credential.leafToken;
  }

  /** The separate import envelope keeps pre-cutover readers on their original token. */
  private sessionCredential(
    row: Pick<BridgeRow, 'protected_session' | 'authority_protected_session'>,
  ): z.infer<typeof protectedSession> {
    if (
      this.options.authority &&
      row.authority_protected_session !== null &&
      row.authority_protected_session !== undefined
    ) {
      const imported = this.unprotect(row.authority_protected_session);
      const original = this.unprotect(row.protected_session);
      if (!('authorityProof' in imported) || imported.sessionId !== original.sessionId)
        throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
      return imported;
    }
    return this.unprotect(row.protected_session);
  }

  private async checkAuthoritySession(row: BridgeRow, sessionId: string): Promise<void> {
    const credential = this.sessionCredential(row);
    if (credential.sessionId !== sessionId)
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    if (!('authorityProof' in credential)) throw new FoundationError('AUTH_REAUTH_REQUIRED');
    const checked = await this.options.authority!.check(credential.authorityProof);
    if (checked.leafUserId !== row.leaf_user_id)
      throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
    if (Date.parse(checked.expiresAt) <= Date.now())
      throw new FoundationError('AUTH_REAUTH_REQUIRED');
  }

  private async authorityLogin(
    email: string,
    password: string,
    previousSessionId: string | undefined,
    requestId: string,
  ): Promise<BridgeLoginResult> {
    const authority = this.options.authority!;
    let previousProof: string | undefined;
    let reusable: string | undefined;
    let protectedPrevious: string | null = null;
    if (previousSessionId && /^[a-f0-9]{64}$/.test(previousSessionId)) {
      const previous = await this.options.pool.query<BridgeRow & { email: string }>(
        `SELECT b.*,i.email FROM leaf_foundation.bridge_sessions b
         JOIN leaf_foundation.sessions s USING(tenant_id,river_user_id,session_hash)
         JOIN leaf_foundation.identities i USING(tenant_id,river_user_id,leaf_user_id)
         WHERE b.tenant_id=$1 AND b.session_hash=$2 AND lower(i.email)=$3
         AND b.revoked_at IS NULL AND s.revoked_at IS NULL
         AND b.expires_at>clock_timestamp() AND s.expires_at>clock_timestamp()`,
        [this.options.tenantId, hash(previousSessionId), email],
      );
      if (previous.rows.length === 1) {
        const credential = this.sessionCredential(previous.rows[0]);
        if (credential.sessionId !== previousSessionId)
          throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
        if ('authorityProof' in credential) {
          previousProof = credential.authorityProof;
          reusable = previousSessionId;
          protectedPrevious = this.protectCredential(credential.sessionId, {
            authorityProof: credential.authorityProof,
          });
        }
      }
    }
    const inputHash = createHmac('sha256', this.options.encryptionKey)
      .update(
        JSON.stringify(['authority-login-attempt-v1', this.options.tenantId, email, password]),
      )
      .digest('hex');
    const attempt = await this.options.pool.query<{
      input_hash: string;
      previous_cookie_hash: string;
      protected_previous_context: string | null;
    }>(
      `INSERT INTO leaf_foundation.authority_login_attempts
       (tenant_id,request_id,input_hash,previous_cookie_hash,protected_previous_context) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(tenant_id,request_id) DO UPDATE SET request_id=EXCLUDED.request_id
       RETURNING input_hash,previous_cookie_hash,protected_previous_context`,
      [
        this.options.tenantId,
        requestId,
        inputHash,
        hash(previousSessionId ?? ''),
        protectedPrevious,
      ],
    );
    const saved = attempt.rows[0];
    const savedContext = saved.protected_previous_context
      ? this.unprotect(saved.protected_previous_context)
      : undefined;
    if (savedContext && !('authorityProof' in savedContext))
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    reusable =
      savedContext?.sessionId ??
      createHmac('sha256', this.options.encryptionKey)
        .update(JSON.stringify(['authority-device-attempt-v1', this.options.tenantId, requestId]))
        .digest('hex');
    if (
      saved.input_hash !== inputHash ||
      (saved.previous_cookie_hash !== hash(previousSessionId ?? '') &&
        reusable !== previousSessionId)
    )
      throw new FoundationError('INVALID_LOGIN_ATTEMPT');
    previousProof =
      savedContext && 'authorityProof' in savedContext ? savedContext.authorityProof : undefined;
    const authenticated = await authority.authenticate(email, password, {
      requestId,
      ...(previousProof ? { previousProof } : {}),
    });
    if (authenticated.identity.email.toLowerCase() !== email)
      throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
    const existing = await this.options.pool.query<{ leaf_user_id: string }>(
      'SELECT leaf_user_id FROM leaf_foundation.identities WHERE tenant_id=$1 AND lower(email)=$2',
      [this.options.tenantId, email],
    );
    if (existing.rows.some((row) => row.leaf_user_id !== authenticated.identity.leafUserId))
      throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
    // Admission remains centrally registered for retries of this exact attempt.
    return await this.identityLease(authenticated.identity.leafUserId, (fence) =>
      this.finishLogin(
        authenticated.identity,
        reusable,
        fence,
        { authorityProof: authenticated.proof },
        authenticated.expiresAt,
      ),
    );
  }

  /** Explicit operational migration. Never called by context/check or at startup. */
  async migrateAuthoritySessions(
    limit: number = 100,
    afterSessionHash?: string,
  ): Promise<{
    nextCursor: string | null;
    scanned: number;
    attempted: number;
    migrated: number;
    failures: Array<{ sessionHash: string; code: string }>;
  }> {
    if (!this.options.authority) throw new FoundationError('AUTHORITY_NOT_CONFIGURED');
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new FoundationError('INVALID_MIGRATION_LIMIT');
    if (afterSessionHash !== undefined && !/^[a-f0-9]{64}$/.test(afterSessionHash))
      throw new FoundationError('INVALID_MIGRATION_CURSOR');
    const rows = await this.options.pool.query<BridgeRow & { session_hash: string }>(
      `SELECT b.* FROM leaf_foundation.bridge_sessions b JOIN leaf_foundation.sessions s
       USING(tenant_id,river_user_id,session_hash) WHERE b.tenant_id=$1
       AND b.revoked_at IS NULL AND s.revoked_at IS NULL
       AND b.expires_at>clock_timestamp() AND s.expires_at>clock_timestamp()
       AND ($3::text IS NULL OR b.session_hash>$3)
       ORDER BY b.session_hash LIMIT $2`,
      [this.options.tenantId, limit, afterSessionHash ?? null],
    );
    const failures: Array<{ sessionHash: string; code: string }> = [];
    let attempted = 0;
    let migrated = 0;
    for (const row of rows.rows) {
      try {
        const old = this.unprotect(row.protected_session);
        if (hash(old.sessionId) !== row.session_hash)
          throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
        if (row.authority_protected_session !== null) {
          const imported = this.sessionCredential(row);
          if (imported.sessionId !== old.sessionId || !('authorityProof' in imported))
            throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
          continue;
        }
        if ('authorityProof' in old) continue;
        attempted++;
        await this.identityLease(row.leaf_user_id, async (fence) => {
          const token = await this.localIdentityCredential(row.leaf_user_id);
          const imported = await this.options.authority!.migrate({
            existingLeafToken: token,
            expectedLeafUserId: row.leaf_user_id,
            sessionHash: row.session_hash,
          });
          if (imported.identity.leafUserId !== row.leaf_user_id)
            throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
          await this.withIdentityFence(row.leaf_user_id, fence, async (connection) => {
            const updated = await connection.query(
              `UPDATE leaf_foundation.bridge_sessions SET authority_protected_session=$4
               WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
               AND protected_session=$5 AND authority_protected_session IS NULL
               AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
              [
                this.options.tenantId,
                row.river_user_id,
                row.session_hash,
                this.protectCredential(old.sessionId, { authorityProof: imported.proof }),
                row.protected_session,
              ],
            );
            if (updated.rowCount !== 1)
              throw new FoundationError('SESSION_CHANGED_DURING_MIGRATION');
          });
        });
        migrated++;
      } catch (error) {
        const safe = [
          'AUTH_REAUTH_REQUIRED',
          'AUTHORITY_UNAVAILABLE',
          'LOGIN_IDENTITY_MISMATCH',
          'SESSION_CHANGED_DURING_MIGRATION',
          'UPSTREAM_CREDENTIAL_UNAVAILABLE',
          'BRIDGE_SESSION_INTEGRITY_FAILED',
        ];
        const code =
          error instanceof FoundationError && safe.includes(error.code)
            ? error.code
            : 'AUTHORITY_MIGRATION_FAILED';
        failures.push({ sessionHash: row.session_hash, code });
      }
    }
    return {
      attempted,
      migrated,
      failures,
      scanned: rows.rows.length,
      nextCursor: rows.rows.length === limit ? rows.rows[rows.rows.length - 1].session_hash : null,
    };
  }

  async login(
    email: string,
    password: string,
    previousSessionId?: string,
    requestId: string = randomUUID(),
  ): Promise<BridgeLoginResult> {
    if (!z.string().uuid().safeParse(requestId).success)
      throw new FoundationError('INVALID_LOGIN_ATTEMPT');
    const normalizedEmail = email.trim().toLowerCase();
    if (
      !z.string().email().safeParse(normalizedEmail).success ||
      !password ||
      password.length > 4096
    )
      throw new FoundationError('INVALID_LOGIN_CREDENTIALS');
    if (this.options.authority)
      return this.authorityLogin(normalizedEmail, password, previousSessionId, requestId);
    const connection = await (this.options.leasePool ?? this.options.pool).connect();
    const lockName = JSON.stringify(['leaf-login-email', this.options.tenantId, normalizedEmail]);
    let locked = false;
    let connectionFailed = false;
    const failed = () => {
      connectionFailed = true;
    };
    const assertEmailLock = () => {
      if (connectionFailed) throw new FoundationError('LOGIN_LEASE_CONNECTION_LOST');
    };
    connection.on('error', failed);
    try {
      await connection.query('SET statement_timeout = 8000');
      await connection.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lockName]);
      locked = true;
      const existing = await this.options.pool.query<{
        leaf_user_id: string;
        river_user_id: string;
      }>(
        `SELECT leaf_user_id,river_user_id FROM leaf_foundation.identities
         WHERE tenant_id=$1 AND lower(email)=$2`,
        [this.options.tenantId, normalizedEmail],
      );
      if (existing.rows.length > 1) throw new FoundationError('AMBIGUOUS_LOGIN_IDENTITY');
      const run = async (fence?: IdentityFence) => {
        const reusable = existing.rows[0]
          ? await this.checkDeviceLimit(existing.rows[0].river_user_id, previousSessionId)
          : undefined;
        const authenticated = await this.directLoginClient().authenticate(
          normalizedEmail,
          password,
        );
        assertEmailLock();
        fence?.assertActive();
        if (
          authenticated.email.toLowerCase() !== normalizedEmail ||
          (existing.rows[0] && authenticated.leafUserId !== existing.rows[0].leaf_user_id)
        )
          throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
        // Publish a rotated token before provisioning a device. Existing devices must
        // retain the token even if native provisioning subsequently fails.
        const finish = async (activeFence: IdentityFence) => {
          assertEmailLock();
          activeFence.assertActive();
          await this.saveUpstreamCredential(
            authenticated.leafUserId,
            authenticated.sessionToken,
            activeFence,
          );
          return this.finishLogin(authenticated, reusable, activeFence, {
            leafToken: authenticated.sessionToken,
          });
        };
        return fence
          ? finish(fence)
          : this.identityLease(authenticated.leafUserId, finish, connection);
      };
      return existing.rows[0]
        ? await this.identityLease(existing.rows[0].leaf_user_id, run, connection)
        : await run();
    } finally {
      try {
        await this.releaseLease(connection, locked, lockName);
      } finally {
        connection.removeListener('error', failed);
      }
    }
  }

  async getLoginPolicy(): Promise<{ maxDevices: number }> {
    if (this.options.authority) return this.options.authority.getPolicy();
    const result = await this.options.pool.query<{ max_devices: number }>(
      'SELECT max_devices FROM leaf_foundation.login_policy WHERE tenant_id=$1',
      [this.options.tenantId],
    );
    return { maxDevices: result.rows[0]?.max_devices ?? 3 };
  }

  async setLoginPolicy(maxDevices: number, actorUserId: string): Promise<{ maxDevices: number }> {
    if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20)
      throw new FoundationError('INVALID_DEVICE_LIMIT');
    requireId(actorUserId);
    if (this.options.authority) {
      const policy = await this.options.authority.setPolicy(maxDevices);
      await this.options.pool.query(
        `INSERT INTO leaf_foundation.audits(tenant_id,river_user_id,session_hash,event) VALUES($1,$2,$3,$4)`,
        [
          this.options.tenantId,
          actorUserId,
          hash(randomBytes(32).toString('hex')),
          `login-policy:set:${maxDevices}`,
        ],
      );
      return policy;
    }
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(
        `INSERT INTO leaf_foundation.login_policy(tenant_id,max_devices) VALUES($1,$2)
         ON CONFLICT(tenant_id) DO UPDATE SET max_devices=EXCLUDED.max_devices,updated_at=clock_timestamp()`,
        [this.options.tenantId, maxDevices],
      );
      await connection.query(
        `INSERT INTO leaf_foundation.audits(tenant_id,river_user_id,session_hash,event)
         VALUES($1,$2,$3,$4)`,
        [
          this.options.tenantId,
          actorUserId,
          hash(randomBytes(32).toString('hex')),
          `login-policy:set:${maxDevices}`,
        ],
      );
      await connection.query('COMMIT');
      return { maxDevices };
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async listLoginSessions(riverUserId: string): Promise<LoginDeviceSession[]> {
    requireId(riverUserId);
    if (this.options.authority) {
      const leafUserId = await this.boundLeafUserId(riverUserId);
      return (await this.options.authority.listSessions(leafUserId)).sessions;
    }
    const result = await this.options.pool.query<{
      session_hash: string;
      created_at: Date | null;
      last_attempt_at: Date;
      expires_at: Date;
    }>(
      `SELECT b.session_hash,b.created_at,b.last_attempt_at,b.expires_at
       FROM leaf_foundation.bridge_sessions b JOIN leaf_foundation.sessions s
         USING(tenant_id,river_user_id,session_hash)
       WHERE b.tenant_id=$1 AND b.river_user_id=$2 AND b.revoked_at IS NULL
         AND s.revoked_at IS NULL AND b.expires_at>clock_timestamp()
         AND s.expires_at>clock_timestamp() ORDER BY b.created_at,b.session_hash`,
      [this.options.tenantId, riverUserId],
    );
    return result.rows.map((row) => ({
      id: row.session_hash,
      createdAt: row.created_at?.toISOString() ?? null,
      lastAttemptAt: row.last_attempt_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      channel: 'web',
    }));
  }

  async revokeLoginSession(
    riverUserId: string,
    sessionHash: string,
    actorUserId: string,
  ): Promise<void> {
    requireId(riverUserId);
    requireId(actorUserId);
    if (this.options.authority) {
      if (!z.string().uuid().safeParse(sessionHash).success)
        throw new FoundationError('INVALID_SESSION_REFERENCE');
      const leafUserId = await this.boundLeafUserId(riverUserId);
      await this.options.authority.revoke(leafUserId, sessionHash);
      await this.options.pool.query(
        `INSERT INTO leaf_foundation.audits(tenant_id,river_user_id,session_hash,event) VALUES($1,$2,$3,$4)`,
        [
          this.options.tenantId,
          actorUserId,
          hash(sessionHash),
          `session:admin-revoke:${riverUserId}`,
        ],
      );
      return;
    }
    if (!/^[a-f0-9]{64}$/.test(sessionHash)) throw new FoundationError('SESSION_INVALID');
    const sessionId = await this.resolveSessionReference(riverUserId, sessionHash);
    await this.logout(await this.context(riverUserId, sessionId), actorUserId);
  }

  private async checkDeviceLimit(
    riverUserId: string,
    previousSessionId?: string,
  ): Promise<string | undefined> {
    const [policy, sessions] = await Promise.all([
      this.getLoginPolicy(),
      this.listLoginSessions(riverUserId),
    ]);
    if (
      previousSessionId &&
      /^[a-f0-9]{64}$/.test(previousSessionId) &&
      sessions.some((session) => session.id === hash(previousSessionId))
    )
      return previousSessionId;
    if (sessions.length >= policy.maxDevices) throw new FoundationError('DEVICE_LIMIT_REACHED');
    return undefined;
  }

  private async saveUpstreamCredential(
    leafUserId: string,
    leafToken: string,
    fence: IdentityFence,
  ): Promise<void> {
    const credentialId = randomBytes(32).toString('hex');
    await this.withIdentityFence(leafUserId, fence, (connection) =>
      connection.query(
        `INSERT INTO leaf_foundation.upstream_credentials
       (tenant_id,leaf_user_id,protected_credential,source_session_hash) VALUES($1,$2,$3,$4)
       ON CONFLICT(tenant_id,leaf_user_id) DO UPDATE
       SET protected_credential=EXCLUDED.protected_credential,
         source_session_hash=EXCLUDED.source_session_hash,updated_at=clock_timestamp()`,
        [
          this.options.tenantId,
          leafUserId,
          this.protect(credentialId, leafToken),
          hash(credentialId),
        ],
      ),
    );
  }

  private async withIdentityFence<T>(
    leafUserId: string,
    fence: IdentityFence,
    run: (connection: PoolClient) => Promise<T>,
  ): Promise<T> {
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      const lease = await connection.query<{ generation: string }>(
        `SELECT generation::text FROM leaf_foundation.identity_leases
         WHERE tenant_id=$1 AND leaf_user_id=$2 FOR SHARE`,
        [this.options.tenantId, leafUserId],
      );
      if (lease.rows[0]?.generation !== fence.generation)
        throw new FoundationError('IDENTITY_LEASE_SUPERSEDED');
      fence.assertActive();
      const result = await run(connection);
      fence.assertActive();
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async identityLease<T>(
    leafUserId: string,
    run: (fence: IdentityFence) => Promise<T>,
    existingConnection?: PoolClient,
  ): Promise<T> {
    const connection =
      existingConnection ?? (await (this.options.leasePool ?? this.options.pool).connect());
    const name = JSON.stringify(['leaf-bridge-identity-sync', this.options.tenantId, leafUserId]);
    let locked = false;
    let connectionFailed = false;
    const failed = () => {
      connectionFailed = true;
    };
    connection.on('error', failed);
    try {
      // A damaged or blocked identity row must not leave the login request spinning forever.
      await connection.query('SET statement_timeout = 8000');
      await connection.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [name]);
      locked = true;
      const lease = await connection.query<{ generation: string }>(
        `INSERT INTO leaf_foundation.identity_leases(tenant_id,leaf_user_id,generation)
        VALUES($1,$2,1) ON CONFLICT(tenant_id,leaf_user_id)
        DO UPDATE SET generation=leaf_foundation.identity_leases.generation+1
        RETURNING generation::text`,
        [this.options.tenantId, leafUserId],
      );
      const fence: IdentityFence = {
        generation: lease.rows[0].generation,
        assertActive: () => {
          if (connectionFailed) throw new FoundationError('IDENTITY_LEASE_CONNECTION_LOST');
        },
      };
      fence.assertActive();
      const result = await run(fence);
      fence.assertActive();
      return result;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '57014')
        throw new FoundationError('IDENTITY_STORE_TIMEOUT');
      throw error;
    } finally {
      try {
        await this.releaseLease(connection, locked, name, existingConnection === undefined);
      } finally {
        connection.removeListener('error', failed);
      }
    }
  }

  private async updateVerifiedSessionName(
    context: AuthContext,
    verifiedName: string | undefined,
    fence: IdentityFence,
  ): Promise<void> {
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      const lease = await connection.query<{ generation: string }>(
        `SELECT generation::text FROM leaf_foundation.identity_leases
        WHERE tenant_id=$1 AND leaf_user_id=$2 FOR SHARE`,
        [context.tenantId, context.leafUserId],
      );
      if (lease.rows.length !== 1 || lease.rows[0].generation !== fence.generation)
        throw new FoundationError('IDENTITY_LEASE_SUPERSEDED');
      fence.assertActive();
      await connection.query(
        `UPDATE leaf_foundation.bridge_sessions
        SET verified_name=$4
        WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3 AND revoked_at IS NULL`,
        [context.tenantId, context.riverUserId, hash(context.sessionId), verifiedName ?? null],
      );
      fence.assertActive();
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async releaseLease(
    connection: PoolClient,
    locked: boolean,
    name: string,
    release = true,
  ): Promise<void> {
    try {
      if (locked)
        await connection.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [name]);
      await connection.query('RESET statement_timeout');
    } catch (error) {
      if (release) connection.release(true);
      throw error;
    }
    if (release) connection.release();
  }

  private async finishLogin(
    authenticated: VerifiedIdentity,
    previousSessionId: string | undefined,
    fence: IdentityFence,
    credential: { leafToken: string } | { authorityProof: string },
    authorityExpiry?: string,
  ): Promise<BridgeLoginResult> {
    const identity: VerifiedIdentity = {
      leafUserId: authenticated.leafUserId,
      email: authenticated.email,
      name: authenticated.name,
      ...(authenticated.displayName === undefined
        ? {}
        : { displayName: authenticated.displayName }),
      ...(authenticated.memberships === undefined
        ? {}
        : { memberships: authenticated.memberships }),
    };
    const verifiedName = sessionDisplayNameFromVerifiedProfile(
      identity.displayName ?? identity.name,
    );
    const proposedId = randomBytes(12).toString('hex');
    const binding = await this.options.pool.query<{ river_user_id: string }>(
      `
      INSERT INTO leaf_foundation.login_bindings(tenant_id,leaf_user_id,river_user_id)
      VALUES ($1,$2,$3) ON CONFLICT (tenant_id,leaf_user_id)
      DO UPDATE SET leaf_user_id=EXCLUDED.leaf_user_id RETURNING river_user_id`,
      [this.options.tenantId, identity.leafUserId, proposedId],
    );
    if (binding.rows.length !== 1) throw new FoundationError('LOGIN_BINDING_FAILED');
    const riverUserId = binding.rows[0].river_user_id;
    if (!fence) throw new FoundationError('IDENTITY_LEASE_REQUIRED');
    await this.withIdentityFence(identity.leafUserId, fence, async (client) => {
      await this.options.provisionUser(riverUserId, identity, client);
    });
    const sessionId = previousSessionId ?? randomBytes(32).toString('hex');
    const expiresAt = new Date(
      Math.min(
        Date.now() + this.options.sessionTtlMs,
        authorityExpiry ? Date.parse(authorityExpiry) : Infinity,
      ),
    );
    const context: AuthContext = {
      tenantId: this.options.tenantId,
      riverUserId,
      leafUserId: identity.leafUserId,
      sessionId,
    };
    await this.options.foundation.bindSession(context, identity, expiresAt, fence);
    try {
      await this.withIdentityFence(identity.leafUserId, fence, (connection) =>
        connection.query(
          `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,verified_name,expires_at,last_attempt_at,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),clock_timestamp())
      ON CONFLICT(tenant_id,session_hash) DO UPDATE SET
        protected_session=EXCLUDED.protected_session,authority_protected_session=NULL,verified_name=EXCLUDED.verified_name,
        expires_at=EXCLUDED.expires_at,last_attempt_at=clock_timestamp()
      WHERE leaf_foundation.bridge_sessions.river_user_id=EXCLUDED.river_user_id
        AND leaf_foundation.bridge_sessions.revoked_at IS NULL`,
          [
            context.tenantId,
            riverUserId,
            identity.leafUserId,
            hash(sessionId),
            this.protectCredential(sessionId, credential),
            verifiedName ?? null,
            expiresAt,
          ],
        ),
      );
      // Access Right refresh is a separate workspace operation. A verified login must
      // not wait for that remote service; scope checks still reject absent/stale rights.
      const verifiedContext = this.options.authority
        ? context
        : await this.context(riverUserId, sessionId);
      return { riverUserId, sessionId, expiresAt, verifiedContext };
    } catch (error) {
      const connection = await this.options.pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query(
          `UPDATE leaf_foundation.bridge_sessions
          SET revoked_at=clock_timestamp(),protected_session='',authority_protected_session=NULL WHERE tenant_id=$1 AND session_hash=$2`,
          [context.tenantId, hash(sessionId)],
        );
        await connection.query(
          `UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()
          WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
          [context.tenantId, riverUserId, hash(sessionId)],
        );
        await connection.query('COMMIT');
      } catch (cleanupError) {
        await connection.query('ROLLBACK');
        const failure = new FoundationError('LOGIN_COMPENSATION_FAILED');
        Object.defineProperty(failure, 'cause', { value: [error, cleanupError] });
        throw failure;
      } finally {
        connection.release();
      }
      throw error;
    }
  }

  async context(riverUserId: string, sessionId: string, client?: PoolClient): Promise<AuthContext> {
    return (await this.sessionContext(riverUserId, sessionId, client)).context;
  }

  /** Resolve only the original live session named by a host-proven handoff. Never select a newer login. */
  async resolveSessionReference(riverUserId: string, sessionHash: string): Promise<string> {
    requireId(riverUserId);
    if (!/^[a-f0-9]{64}$/.test(sessionHash)) throw new FoundationError('SESSION_INVALID');
    const result = await this.options.pool.query<BridgeRow>(
      `SELECT b.tenant_id,b.river_user_id,b.leaf_user_id,b.verified_name,b.protected_session,b.authority_protected_session,b.expires_at
       FROM leaf_foundation.bridge_sessions b
       JOIN leaf_foundation.sessions s ON s.tenant_id=b.tenant_id
         AND s.river_user_id=b.river_user_id AND s.session_hash=b.session_hash
       WHERE b.tenant_id=$1 AND b.river_user_id=$2 AND b.session_hash=$3
         AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
         AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
      [this.options.tenantId, riverUserId, sessionHash],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    const session = this.sessionCredential(result.rows[0]);
    if (hash(session.sessionId) !== sessionHash) {
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    }
    const context = await this.context(riverUserId, session.sessionId);
    if (context.leafUserId !== result.rows[0].leaf_user_id) {
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    }
    return session.sessionId;
  }

  /** Hold the same session rows logout updates until the caller's batch commits. */
  async authorizeWrite(context: AuthContext, client: PoolClient): Promise<void> {
    if (context.tenantId !== this.options.tenantId || !/^[a-f0-9]{64}$/.test(context.sessionId))
      throw new FoundationError('SESSION_INVALID');
    const values = [context.tenantId, context.riverUserId, hash(context.sessionId)];
    const bridge = await client.query<BridgeRow>(
      `SELECT leaf_user_id,protected_session,authority_protected_session FROM leaf_foundation.bridge_sessions
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
       AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`,
      values,
    );
    if (bridge.rows.length !== 1 || bridge.rows[0].leaf_user_id !== context.leafUserId)
      throw new FoundationError('SESSION_INVALID');
    const foundation = await client.query(
      `SELECT session_hash FROM leaf_foundation.sessions
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
       AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`,
      values,
    );
    if (foundation.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    if (this.options.authority) await this.checkAuthoritySession(bridge.rows[0], context.sessionId);
  }

  async sessionContext(
    riverUserId: string,
    sessionId: string,
    client?: PoolClient,
  ): Promise<{ context: AuthContext; expiresAt: string; verifiedName?: string }> {
    requireId(riverUserId);
    if (!/^[a-f0-9]{64}$/.test(sessionId)) throw new FoundationError('SESSION_INVALID');
    const result = await (client ?? this.options.pool).query<BridgeRow>(
      `
      SELECT b.tenant_id,b.river_user_id,b.leaf_user_id,b.verified_name,b.protected_session,b.authority_protected_session,b.expires_at
      FROM leaf_foundation.bridge_sessions b
      JOIN leaf_foundation.sessions s ON s.tenant_id=b.tenant_id
        AND s.river_user_id=b.river_user_id AND s.session_hash=b.session_hash
      WHERE b.tenant_id=$1 AND b.river_user_id=$2 AND b.session_hash=$3
        AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
      [this.options.tenantId, riverUserId, hash(sessionId)],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    if (this.options.authority) await this.checkAuthoritySession(result.rows[0], sessionId);
    return {
      context: {
        tenantId: this.options.tenantId,
        riverUserId,
        leafUserId: result.rows[0].leaf_user_id,
        sessionId,
      },
      expiresAt: result.rows[0].expires_at.toISOString(),
      ...(result.rows[0].verified_name ? { verifiedName: result.rows[0].verified_name } : {}),
    };
  }

  cacheKey(context: AuthContext): string {
    if (context.tenantId !== this.options.tenantId) throw new FoundationError('INVALID_CONTEXT');
    return createHmac('sha256', this.options.encryptionKey)
      .update(
        JSON.stringify([
          'leaf-browser-cache-v1',
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
        ]),
      )
      .digest('base64');
  }

  async refresh(
    suppliedContext: AuthContext,
    reason: RefreshReason,
    requestId: string,
  ): Promise<RefreshResult> {
    const context = await this.context(suppliedContext.riverUserId, suppliedContext.sessionId);
    if (
      context.tenantId !== suppliedContext.tenantId ||
      context.leafUserId !== suppliedContext.leafUserId
    ) {
      throw new FoundationError('INVALID_CONTEXT');
    }
    return this.identityLease(context.leafUserId, (fence) =>
      this.refreshUnderLease(context, reason, requestId, fence),
    );
  }

  private async refreshUnderLease(
    context: AuthContext,
    reason: RefreshReason,
    requestId: string,
    fence: IdentityFence,
  ): Promise<RefreshResult> {
    await this.context(context.riverUserId, context.sessionId);
    const result = await this.options.pool.query<BridgeRow>(
      `
      SELECT tenant_id,river_user_id,leaf_user_id,protected_session,authority_protected_session,expires_at
      FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [context.tenantId, context.riverUserId, hash(context.sessionId)],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    const session = this.sessionCredential(result.rows[0]);
    if (session.sessionId !== context.sessionId)
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    try {
      let identity: MembershipVerifiedIdentity;
      if (this.options.authority) {
        if (!('authorityProof' in session)) throw new FoundationError('AUTH_REAUTH_REQUIRED');
        identity = await this.options.authority.verify(session.authorityProof);
        if (identity.leafUserId !== context.leafUserId)
          throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
      } else {
        const credentials = await this.localIdentityCredential(context.leafUserId);
        identity = await this.directLoginClient().verify(credentials, context.leafUserId);
      }
      fence.assertActive();
      await this.options.foundation.bindSession(
        context,
        identity,
        result.rows[0].expires_at,
        fence,
      );
      const verifiedName = sessionDisplayNameFromVerifiedProfile(
        identity.displayName ?? identity.name,
      );
      await this.updateVerifiedSessionName(context, verifiedName, fence);
    } catch (error) {
      // A denied profile/group refresh is not proof that the authenticated login changed.
      // The verified profile ID mismatch is the authoritative identity-revocation signal here.
      if (error instanceof FoundationError && error.code === 'LOGIN_IDENTITY_MISMATCH') {
        await this.logout(context);
      }
      throw error;
    } finally {
      await this.options.pool.query(
        `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()
        WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
    }
    return this.options.foundation.refresh(context, reason, { requestId, fence });
  }

  async logout(context: AuthContext, adminActorUserId?: string): Promise<void> {
    if (context.tenantId !== this.options.tenantId || !/^[a-f0-9]{64}$/.test(context.sessionId)) {
      throw new FoundationError('INVALID_CONTEXT');
    }
    if (this.options.authority) {
      const row = await this.options.pool.query<BridgeRow>(
        `SELECT * FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
      if (row.rows.length !== 1 || row.rows[0].leaf_user_id !== context.leafUserId)
        throw new FoundationError('INVALID_CONTEXT');
      const credential = this.sessionCredential(row.rows[0]);
      if (credential.sessionId !== context.sessionId)
        throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
      if ('authorityProof' in credential)
        await this.options.authority.logout(credential.authorityProof);
    }
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      const owner = await connection.query<{ leaf_user_id: string }>(
        `SELECT leaf_user_id
        FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3 FOR UPDATE`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
      if (owner.rows.length !== 1 || owner.rows[0].leaf_user_id !== context.leafUserId) {
        throw new FoundationError('INVALID_CONTEXT');
      }
      await connection.query(
        `UPDATE leaf_foundation.bridge_sessions
        SET revoked_at=clock_timestamp(),protected_session='',authority_protected_session=NULL WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
      await connection.query(
        `UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()
        WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
      await connection.query(
        `INSERT INTO leaf_foundation.audits(tenant_id,river_user_id,session_hash,event)
        VALUES ($1,$2,$3,$4)`,
        [
          context.tenantId,
          adminActorUserId ?? context.riverUserId,
          hash(context.sessionId),
          adminActorUserId ? `session:admin-revoke:${context.riverUserId}` : 'logout',
        ],
      );
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async daily(): Promise<{ attempted: number; failures: string[] }> {
    const leader = await (this.options.leasePool ?? this.options.pool).connect();
    let locked = false;
    try {
      const lock = await leader.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [`leaf-bridge-daily:${this.options.tenantId}`],
      );
      locked = lock.rows[0].locked;
      if (!locked) return { attempted: 0, failures: [] };
      const due = await leader.query<BridgeRow & { session_hash: string }>(
        `SELECT tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,authority_protected_session,expires_at
        FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND revoked_at IS NULL
        AND expires_at>clock_timestamp() AND last_attempt_at<=clock_timestamp()-interval '24 hours'
        ORDER BY last_attempt_at LIMIT 100`,
        [this.options.tenantId],
      );
      const failures: string[] = [];
      let attempted = 0;
      for (const row of due.rows) {
        try {
          const claimed = await leader.query(
            `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()
             WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
             AND revoked_at IS NULL AND expires_at>clock_timestamp()
             AND last_attempt_at<=clock_timestamp()-interval '24 hours'
             RETURNING session_hash`,
            [row.tenant_id, row.river_user_id, row.session_hash],
          );
          if (claimed.rowCount !== 1) continue;
          const credentials = this.sessionCredential(row);
          // A legacy direct-login token cannot be refreshed in authority mode.
          // Keep it available for the normal re-authentication response when used,
          // but do not report the same known-unrefreshable row as a daily failure.
          if (!('authorityProof' in credentials)) continue;
          attempted++;
          const result = await this.refresh(
            {
              tenantId: row.tenant_id,
              riverUserId: row.river_user_id,
              leafUserId: row.leaf_user_id,
              sessionId: credentials.sessionId,
            },
            'daily',
            randomUUID(),
          );
          if (!result.success) failures.push('DAILY_ACCESS_REFRESH_FAILED');
        } catch (error) {
          failures.push(error instanceof FoundationError ? error.code : 'DAILY_REFRESH_FAILED');
        }
      }
      return { attempted, failures };
    } finally {
      await this.releaseLease(leader, locked, `leaf-bridge-daily:${this.options.tenantId}`);
    }
  }
}
