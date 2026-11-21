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
import type { RefreshResult } from '../foundation/service';
import type { LeafLoginResult } from './client';
import { FoundationError, requireId } from '../foundation/types';
import { LeafFoundation, hash } from '../foundation/service';
import { LeafLoginClient } from './client';

const protectedSession = z.object({
  sessionId: z.string().length(64),
  leafToken: z.string().min(1),
});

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
  expires_at: Date;
}

export interface LoginBridgeOptions {
  pool: Pool;
  leasePool?: Pool;
  foundation: LeafFoundation;
  loginClient: LeafLoginClient;
  tenantId: string;
  encryptionKey: Buffer;
  sessionTtlMs: number;
  provisionUser: (riverUserId: string, identity: VerifiedIdentity) => Promise<void>;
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
      CREATE INDEX IF NOT EXISTS leaf_login_email
        ON leaf_foundation.identities(tenant_id,lower(email));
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
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.options.encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify({ sessionId, leafToken }), 'utf8'),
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

  async login(
    email: string,
    password: string,
    previousSessionId?: string,
  ): Promise<BridgeLoginResult> {
    const normalizedEmail = email.trim().toLowerCase();
    if (
      !z.string().email().safeParse(normalizedEmail).success ||
      !password ||
      password.length > 4096
    )
      throw new FoundationError('INVALID_LOGIN_CREDENTIALS');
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
        const authenticated = await this.options.loginClient.authenticate(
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
          return this.finishLogin(authenticated, reusable, activeFence);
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
    authenticated: LeafLoginResult,
    previousSessionId?: string,
    fence?: IdentityFence,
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
    await this.withIdentityFence(identity.leafUserId, fence, async () => {
      await this.options.provisionUser(riverUserId, identity);
    });
    const sessionId = previousSessionId ?? randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + this.options.sessionTtlMs);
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
        protected_session=EXCLUDED.protected_session,verified_name=EXCLUDED.verified_name,
        expires_at=EXCLUDED.expires_at,last_attempt_at=clock_timestamp()
      WHERE leaf_foundation.bridge_sessions.river_user_id=EXCLUDED.river_user_id
        AND leaf_foundation.bridge_sessions.revoked_at IS NULL`,
          [
            context.tenantId,
            riverUserId,
            identity.leafUserId,
            hash(sessionId),
            this.protect(sessionId, authenticated.sessionToken),
            verifiedName ?? null,
            expiresAt,
          ],
        ),
      );
      // Access Right refresh is a separate workspace operation. A verified login must
      // not wait for that remote service; scope checks still reject absent/stale rights.
      const verifiedContext = await this.context(riverUserId, sessionId);
      return { riverUserId, sessionId, expiresAt, verifiedContext };
    } catch (error) {
      const connection = await this.options.pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query(
          `UPDATE leaf_foundation.bridge_sessions
          SET revoked_at=clock_timestamp(),protected_session='' WHERE tenant_id=$1 AND session_hash=$2`,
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
      `SELECT b.tenant_id,b.river_user_id,b.leaf_user_id,b.verified_name,b.protected_session,b.expires_at
       FROM leaf_foundation.bridge_sessions b
       JOIN leaf_foundation.sessions s ON s.tenant_id=b.tenant_id
         AND s.river_user_id=b.river_user_id AND s.session_hash=b.session_hash
       WHERE b.tenant_id=$1 AND b.river_user_id=$2 AND b.session_hash=$3
         AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
         AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
      [this.options.tenantId, riverUserId, sessionHash],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    const session = this.unprotect(result.rows[0].protected_session);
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
    const bridge = await client.query<{ leaf_user_id: string }>(
      `SELECT leaf_user_id FROM leaf_foundation.bridge_sessions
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
      SELECT b.tenant_id,b.river_user_id,b.leaf_user_id,b.verified_name,b.protected_session,b.expires_at
      FROM leaf_foundation.bridge_sessions b
      JOIN leaf_foundation.sessions s ON s.tenant_id=b.tenant_id
        AND s.river_user_id=b.river_user_id AND s.session_hash=b.session_hash
      WHERE b.tenant_id=$1 AND b.river_user_id=$2 AND b.session_hash=$3
        AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
      [this.options.tenantId, riverUserId, hash(sessionId)],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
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
      SELECT tenant_id,river_user_id,leaf_user_id,protected_session,expires_at
      FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [context.tenantId, context.riverUserId, hash(context.sessionId)],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
    const session = this.unprotect(result.rows[0].protected_session);
    if (session.sessionId !== context.sessionId)
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    const shared = await this.options.pool.query<{
      protected_credential: string;
      source_session_hash: string;
    }>(
      `SELECT protected_credential,source_session_hash FROM leaf_foundation.upstream_credentials
       WHERE tenant_id=$1 AND leaf_user_id=$2`,
      [context.tenantId, context.leafUserId],
    );
    if (shared.rows.length !== 1) throw new FoundationError('UPSTREAM_CREDENTIAL_UNAVAILABLE');
    const credentials = this.unprotect(shared.rows[0].protected_credential);
    if (hash(credentials.sessionId) !== shared.rows[0].source_session_hash)
      throw new FoundationError('BRIDGE_SESSION_INTEGRITY_FAILED');
    try {
      const identity: MembershipVerifiedIdentity = await this.options.loginClient.verify(
        credentials.leafToken,
        context.leafUserId,
      );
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
        SET revoked_at=clock_timestamp(),protected_session='' WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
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
      const due = await leader.query<BridgeRow>(
        `SELECT tenant_id,river_user_id,leaf_user_id,protected_session,expires_at
        FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND revoked_at IS NULL
        AND expires_at>clock_timestamp() AND last_attempt_at<=clock_timestamp()-interval '24 hours'
        ORDER BY last_attempt_at LIMIT 100`,
        [this.options.tenantId],
      );
      const failures: string[] = [];
      for (const row of due.rows) {
        try {
          const credentials = this.unprotect(row.protected_session);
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
      return { attempted: due.rows.length, failures };
    } finally {
      await this.releaseLease(leader, locked, `leaf-bridge-daily:${this.options.tenantId}`);
    }
  }
}
