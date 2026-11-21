import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { VerifiedIdentity, MembershipVerifiedIdentity } from '../foundation/types';
import type { AuthorityLogin, AuthorityDevice } from './authority-client';
import type { LeafLoginClient, LeafLoginResult } from './client';
import { FoundationError, requireId } from '../foundation/types';

interface AuthorityOptions {
  pool: Pool;
  loginClient: LeafLoginClient;
  encryptionKey: Buffer;
  sessionTtlMs: number;
}
interface SessionRow {
  id: string;
  leaf_user_id: string;
  deployment_id: string;
  proof_hash: string;
  protected_proof: string;
  created_at: Date;
  last_attempt_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');

/** The AWS authority owns upstream tokens and global device admissions. */
export class LeafLoginAuthority {
  constructor(private readonly options: AuthorityOptions) {
    if (
      options.encryptionKey.length !== 32 ||
      !Number.isSafeInteger(options.sessionTtlMs) ||
      options.sessionTtlMs < 60000 ||
      options.sessionTtlMs > 3 * 365 * 86400000
    )
      throw new FoundationError('INVALID_AUTHORITY_CONFIGURATION');
  }

  async bootstrap(): Promise<void> {
    const client = await this.options.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-login-authority-migration',0))",
      );
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS leaf_login_authority;
        CREATE TABLE IF NOT EXISTS leaf_login_authority.accounts(
          leaf_user_id text PRIMARY KEY,normalized_email text NOT NULL UNIQUE,
          protected_token text NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE TABLE IF NOT EXISTS leaf_login_authority.policy(
          singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
          max_devices integer NOT NULL CHECK(max_devices BETWEEN 1 AND 20),updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE TABLE IF NOT EXISTS leaf_login_authority.sessions(
          id uuid PRIMARY KEY,leaf_user_id text NOT NULL REFERENCES leaf_login_authority.accounts,
          deployment_id text NOT NULL,proof_hash text NOT NULL UNIQUE,protected_proof text NOT NULL,
          source_session_hash text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          last_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,revoked_at timestamptz,
          UNIQUE(deployment_id,source_session_hash)
        );
        CREATE INDEX IF NOT EXISTS leaf_authority_account_sessions ON leaf_login_authority.sessions(leaf_user_id) WHERE revoked_at IS NULL;
        CREATE TABLE IF NOT EXISTS leaf_login_authority.requests(
          deployment_id text NOT NULL,request_id text NOT NULL,input_hash text NOT NULL,
          protected_response text NOT NULL,expires_at timestamptz NOT NULL,
          PRIMARY KEY(deployment_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS leaf_login_authority.audit(
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,deployment_id text NOT NULL,
          event text NOT NULL,leaf_user_id text,session_id uuid,
          occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
      `);
      await client.query(
        'INSERT INTO leaf_login_authority.policy(singleton,max_devices) VALUES(true,3) ON CONFLICT DO NOTHING',
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private seal(value: unknown, purpose: string): string {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', this.options.encryptionKey, iv);
    cipher.setAAD(Buffer.from(purpose));
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private open<T>(value: string, purpose: string): T {
    try {
      const data = Buffer.from(value, 'base64'),
        cipher = createDecipheriv('aes-256-gcm', this.options.encryptionKey, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(purpose));
      cipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(),
      ) as T;
    } catch {
      throw new FoundationError('AUTHORITY_CREDENTIAL_INTEGRITY_FAILED');
    }
  }

  private async lock<T>(
    name: string,
    run: (client: PoolClient, assertActive: () => void) => Promise<T>,
    existing?: PoolClient,
  ): Promise<T> {
    const client = existing ?? (await this.options.pool.connect());
    let lost = false,
      locked = false;
    const failed = () => {
      lost = true;
    };
    client.on('error', failed);
    const assertActive = () => {
      if (lost) throw new FoundationError('AUTHORITY_LEASE_LOST');
    };
    const cleanup = async () => {
      try {
        if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [name]);
        if (!existing) {
          await client.query('RESET statement_timeout');
          client.release();
        }
      } catch {
        if (!existing) client.release(true);
        throw new FoundationError('AUTHORITY_LEASE_LOST');
      } finally {
        client.removeListener('error', failed);
      }
    };
    try {
      await client.query('SET statement_timeout = 15000');
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [name]);
      locked = true;
      const result = await run(client, assertActive);
      assertActive();
      return result;
    } finally {
      await cleanup();
    }
  }

  private async transaction<T>(
    client: PoolClient,
    assertActive: () => void,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      await client.query('BEGIN');
      assertActive();
      const result = await run();
      assertActive();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  private identity(result: LeafLoginResult): VerifiedIdentity {
    const { sessionToken: _sessionToken, ...identity } = result;
    return identity;
  }

  private async getSession(
    client: PoolClient,
    deploymentId: string,
    proof: string,
  ): Promise<SessionRow> {
    if (!/^[a-f0-9]{64}$/.test(proof)) throw new FoundationError('AUTH_REAUTH_REQUIRED');
    const result = await client.query<SessionRow>(
      `SELECT * FROM leaf_login_authority.sessions WHERE deployment_id=$1 AND proof_hash=$2
       AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
      [deploymentId, fingerprint(proof)],
    );
    if (result.rows.length !== 1) throw new FoundationError('AUTH_REAUTH_REQUIRED');
    return result.rows[0];
  }

  private async saveAccount(
    client: PoolClient,
    assertActive: () => void,
    result: LeafLoginResult,
  ): Promise<void> {
    assertActive();
    await client.query(
      `INSERT INTO leaf_login_authority.accounts(leaf_user_id,normalized_email,protected_token) VALUES($1,$2,$3)
       ON CONFLICT(leaf_user_id) DO UPDATE SET normalized_email=EXCLUDED.normalized_email,
         protected_token=EXCLUDED.protected_token,updated_at=clock_timestamp()`,
      [
        result.leafUserId,
        result.email.toLowerCase(),
        this.seal(result.sessionToken, 'token:' + result.leafUserId),
      ],
    );
    assertActive();
  }

  private async admission(
    client: PoolClient,
    leafUserId: string,
    previous?: SessionRow,
  ): Promise<void> {
    if (previous && previous.leaf_user_id === leafUserId) return;
    const result = await client.query<{ count: string }>(
      `SELECT count(*)::text FROM leaf_login_authority.sessions
       WHERE leaf_user_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
      [leafUserId],
    );
    const policy = await client.query<{ max_devices: number }>(
      'SELECT max_devices FROM leaf_login_authority.policy WHERE singleton=true FOR SHARE',
    );
    if (Number(result.rows[0].count) >= policy.rows[0].max_devices)
      throw new FoundationError('DEVICE_LIMIT_REACHED');
  }

  private async createSession(
    client: PoolClient,
    deploymentId: string,
    identity: VerifiedIdentity,
    previous?: SessionRow,
    sourceSessionHash?: string,
  ): Promise<AuthorityLogin> {
    const proof = previous
      ? this.open<string>(previous.protected_proof, 'proof:' + previous.id)
      : randomBytes(32).toString('hex');
    const id = previous?.id ?? randomUUID(),
      expiresAt = new Date(Date.now() + this.options.sessionTtlMs).toISOString();
    await client.query(
      `INSERT INTO leaf_login_authority.sessions(id,leaf_user_id,deployment_id,proof_hash,protected_proof,source_session_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET expires_at=EXCLUDED.expires_at,last_attempt_at=clock_timestamp()`,
      [
        id,
        identity.leafUserId,
        deploymentId,
        fingerprint(proof),
        this.seal(proof, 'proof:' + id),
        sourceSessionHash ?? null,
        expiresAt,
      ],
    );
    await client.query(
      'INSERT INTO leaf_login_authority.audit(deployment_id,event,leaf_user_id,session_id) VALUES($1,$2,$3,$4)',
      [deploymentId, previous ? 'session:renew' : 'session:admit', identity.leafUserId, id],
    );
    return { identity, proof, expiresAt };
  }

  async authenticate(
    deploymentId: string,
    input: { email: string; password: string; requestId: string; previousProof?: string },
  ): Promise<AuthorityLogin> {
    const email = input.email.trim().toLowerCase();
    const inputHash = createHmac('sha256', this.options.encryptionKey)
      .update(JSON.stringify([email, input.password, input.previousProof ?? null]))
      .digest('hex');
    return this.lock(
      'request:' + deploymentId + ':' + input.requestId,
      async (client, assertRequest) => {
        const existing = await client.query<{
          input_hash: string;
          protected_response: string;
          expires_at: Date;
        }>('SELECT * FROM leaf_login_authority.requests WHERE deployment_id=$1 AND request_id=$2', [
          deploymentId,
          input.requestId,
        ]);
        if (existing.rows[0]) {
          if (existing.rows[0].input_hash !== inputHash)
            throw new FoundationError('INVALID_AUTHORITY_REQUEST');
          const response = this.open<AuthorityLogin>(
            existing.rows[0].protected_response,
            'request:' + deploymentId + ':' + input.requestId,
          );
          await this.getSession(client, deploymentId, response.proof);
          return response;
        }
        return this.lock(
          'email:' + email,
          async (_client, assertEmail) => {
            const account = await client.query<{ leaf_user_id: string }>(
              'SELECT leaf_user_id FROM leaf_login_authority.accounts WHERE normalized_email=$1',
              [email],
            );
            let previous: SessionRow | undefined;
            if (input.previousProof) {
              try {
                previous = await this.getSession(client, deploymentId, input.previousProof);
              } catch (error) {
                if (!(error instanceof FoundationError) || error.code !== 'AUTH_REAUTH_REQUIRED')
                  throw error;
              }
            }
            const authenticate = async (assertIdentity?: () => void) => {
              if (account.rows[0])
                await this.admission(client, account.rows[0].leaf_user_id, previous);
              const result = await this.options.loginClient.authenticate(email, input.password);
              assertRequest();
              assertEmail();
              assertIdentity?.();
              if (
                result.email.toLowerCase() !== email ||
                (account.rows[0] && result.leafUserId !== account.rows[0].leaf_user_id)
              )
                throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
              const persist = async (assertAccount: () => void) => {
                const assertActive = () => {
                  assertRequest();
                  assertEmail();
                  assertAccount();
                };
                // Save rotation before downstream admission; the fixed external API cannot
                // atomically commit its response with this PostgreSQL transaction.
                try {
                  await this.saveAccount(client, assertActive, result);
                } catch {
                  throw new FoundationError('AUTHORITY_ROTATION_RECOVERY_REQUIRED');
                }
                return this.transaction(client, assertActive, async () => {
                  await this.admission(client, result.leafUserId, previous);
                  const response = await this.createSession(
                    client,
                    deploymentId,
                    this.identity(result),
                    previous?.leaf_user_id === result.leafUserId ? previous : undefined,
                  );
                  await client.query(
                    'INSERT INTO leaf_login_authority.requests(deployment_id,request_id,input_hash,protected_response,expires_at) VALUES($1,$2,$3,$4,$5)',
                    [
                      deploymentId,
                      input.requestId,
                      inputHash,
                      this.seal(response, 'request:' + deploymentId + ':' + input.requestId),
                      response.expiresAt,
                    ],
                  );
                  return response;
                });
              };
              return assertIdentity
                ? persist(assertIdentity)
                : this.lock(
                    'account:' + result.leafUserId,
                    async (_c, assertAccount) => persist(assertAccount),
                    client,
                  );
            };
            return account.rows[0]
              ? this.lock(
                  'account:' + account.rows[0].leaf_user_id,
                  async (_c, assertIdentity) => authenticate(assertIdentity),
                  client,
                )
              : authenticate();
          },
          client,
        );
      },
    );
  }

  async check(
    deploymentId: string,
    proof: string,
  ): Promise<{ leafUserId: string; expiresAt: string }> {
    const client = await this.options.pool.connect();
    try {
      const session = await this.getSession(client, deploymentId, proof);
      return { leafUserId: session.leaf_user_id, expiresAt: session.expires_at.toISOString() };
    } finally {
      client.release();
    }
  }

  async verify(deploymentId: string, proof: string): Promise<MembershipVerifiedIdentity> {
    const admission = await this.check(deploymentId, proof);
    return this.lock('account:' + admission.leafUserId, async (client, assertActive) => {
      const session = await this.getSession(client, deploymentId, proof);
      const account = await client.query<{ protected_token: string }>(
        'SELECT protected_token FROM leaf_login_authority.accounts WHERE leaf_user_id=$1',
        [session.leaf_user_id],
      );
      if (account.rows.length !== 1) throw new FoundationError('AUTH_REAUTH_REQUIRED');
      const token = this.open<string>(
        account.rows[0].protected_token,
        'token:' + session.leaf_user_id,
      );
      // A LEAF outage/denial does not revoke the independent native device admission.
      const identity = await this.options.loginClient.verify(token, session.leaf_user_id);
      assertActive();
      await this.getSession(client, deploymentId, proof);
      await client.query(
        'UPDATE leaf_login_authority.sessions SET last_attempt_at=clock_timestamp() WHERE id=$1',
        [session.id],
      );
      return identity;
    });
  }

  async logout(deploymentId: string, proof: string): Promise<void> {
    const admission = await this.check(deploymentId, proof);
    await this.lock('account:' + admission.leafUserId, async (client, assertActive) =>
      this.transaction(client, assertActive, async () => {
        const session = await this.getSession(client, deploymentId, proof);
        await client.query(
          'UPDATE leaf_login_authority.sessions SET revoked_at=clock_timestamp() WHERE id=$1',
          [session.id],
        );
        await client.query(
          'INSERT INTO leaf_login_authority.audit(deployment_id,event,leaf_user_id,session_id) VALUES($1,$2,$3,$4)',
          [deploymentId, 'session:logout', session.leaf_user_id, session.id],
        );
      }),
    );
  }

  async getPolicy(client?: PoolClient): Promise<{ maxDevices: number }> {
    const result = await (client ?? this.options.pool).query<{ max_devices: number }>(
      'SELECT max_devices FROM leaf_login_authority.policy WHERE singleton=true',
    );
    if (result.rows.length !== 1) throw new FoundationError('AUTHORITY_POLICY_UNAVAILABLE');
    return { maxDevices: result.rows[0].max_devices };
  }

  async setPolicy(deploymentId: string, maxDevices: number): Promise<{ maxDevices: number }> {
    if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20)
      throw new FoundationError('INVALID_AUTHORITY_REQUEST');
    await this.lock('policy', async (client, assertActive) =>
      this.transaction(client, assertActive, async () => {
        await client.query(
          'INSERT INTO leaf_login_authority.policy(singleton,max_devices) VALUES(true,$1) ON CONFLICT(singleton) DO UPDATE SET max_devices=EXCLUDED.max_devices,updated_at=clock_timestamp()',
          [maxDevices],
        );
        await client.query(
          'INSERT INTO leaf_login_authority.audit(deployment_id,event) VALUES($1,$2)',
          [deploymentId, 'policy:set:' + maxDevices],
        );
      }),
    );
    return { maxDevices };
  }

  async listSessions(leafUserId: string): Promise<{ sessions: AuthorityDevice[] }> {
    requireId(leafUserId);
    const result = await this.options.pool.query<SessionRow>(
      'SELECT * FROM leaf_login_authority.sessions WHERE leaf_user_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY created_at,id',
      [leafUserId],
    );
    return {
      sessions: result.rows.map((row) => ({
        id: row.id,
        createdAt: row.created_at.toISOString(),
        lastAttemptAt: row.last_attempt_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        deploymentId: row.deployment_id,
        channel: 'web',
      })),
    };
  }

  async revoke(deploymentId: string, leafUserId: string, id: string): Promise<void> {
    await this.lock('account:' + leafUserId, async (client, assertActive) =>
      this.transaction(client, assertActive, async () => {
        const result = await client.query(
          'UPDATE leaf_login_authority.sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND leaf_user_id=$2 RETURNING id',
          [id, leafUserId],
        );
        if (result.rows.length !== 1) throw new FoundationError('AUTH_REAUTH_REQUIRED');
        await client.query(
          'INSERT INTO leaf_login_authority.audit(deployment_id,event,leaf_user_id,session_id) VALUES($1,$2,$3,$4)',
          [deploymentId, 'session:admin-revoke', leafUserId, id],
        );
      }),
    );
  }

  async migrate(
    deploymentId: string,
    input: { existingLeafToken: string; expectedLeafUserId: string; sessionHash: string },
  ): Promise<AuthorityLogin> {
    return this.lock('account:' + input.expectedLeafUserId, async (client, assertActive) => {
      const requestId = 'migration:' + input.sessionHash;
      const inputHash = createHmac('sha256', this.options.encryptionKey)
        .update(JSON.stringify([input.expectedLeafUserId, input.existingLeafToken]))
        .digest('hex');
      const replay = await client.query<{ input_hash: string; protected_response: string }>(
        'SELECT input_hash,protected_response FROM leaf_login_authority.requests WHERE deployment_id=$1 AND request_id=$2',
        [deploymentId, requestId],
      );
      if (replay.rows[0]) {
        if (replay.rows[0].input_hash !== inputHash)
          throw new FoundationError('AUTH_REAUTH_REQUIRED');
        const response = this.open<AuthorityLogin>(
          replay.rows[0].protected_response,
          'request:' + deploymentId + ':' + requestId,
        );
        if (response.identity.leafUserId !== input.expectedLeafUserId)
          throw new FoundationError('AUTH_REAUTH_REQUIRED');
        await this.getSession(client, deploymentId, response.proof);
        return response;
      }
      const identity = await this.options.loginClient.verify(
        input.existingLeafToken,
        input.expectedLeafUserId,
      );
      assertActive();
      const existing = await client.query<SessionRow>(
        'SELECT * FROM leaf_login_authority.sessions WHERE deployment_id=$1 AND source_session_hash=$2',
        [deploymentId, input.sessionHash],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (
          row.leaf_user_id !== identity.leafUserId ||
          row.revoked_at ||
          row.expires_at <= new Date()
        )
          throw new FoundationError('AUTH_REAUTH_REQUIRED');
        return {
          identity,
          proof: this.open<string>(row.protected_proof, 'proof:' + row.id),
          expiresAt: row.expires_at.toISOString(),
        };
      }
      await this.saveAccount(client, assertActive, {
        ...identity,
        sessionToken: input.existingLeafToken,
      });
      // Existing authenticated devices are grandfathered; only new login admissions
      // consume the configurable cap. Import never rotates the upstream credential.
      return this.transaction(client, assertActive, async () => {
        const response = await this.createSession(
          client,
          deploymentId,
          identity,
          undefined,
          input.sessionHash,
        );
        await client.query(
          'INSERT INTO leaf_login_authority.requests(deployment_id,request_id,input_hash,protected_response,expires_at) VALUES($1,$2,$3,$4,$5)',
          [
            deploymentId,
            requestId,
            inputHash,
            this.seal(response, 'request:' + deploymentId + ':' + requestId),
            response.expiresAt,
          ],
        );
        return response;
      });
    });
  }
}
