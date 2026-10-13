import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { WhatsAppCompanyLineStore } from './store';

const integration = process.env.LEAF_TEST_DATABASE_URL ? describe : describe.skip;
const deadlineMs = 8000;

function isolatedDatabaseURL(): string {
  const value = process.env.LEAF_TEST_DATABASE_URL;
  if (!value) throw new Error('LEAF_TEST_DATABASE_URL_REQUIRED');
  const url = new URL(value);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '55439' ||
    url.pathname !== '/leaf_foundation_test' ||
    url.username !== 'leaf_test'
  ) {
    throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
  }
  return value;
}

class Deferred {
  readonly promise: Promise<void>;
  private resolve!: () => void;

  constructor() {
    this.promise = new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  open(): void {
    this.resolve();
  }
}

function wrapClient(
  client: PoolClient,
  onQuery?: (queryText: string) => Promise<void>,
): PostgresClient {
  return {
    async query<Row extends object = object>(queryText: string, values?: unknown[]) {
      await onQuery?.(queryText);
      const result = await client.query(queryText, values as never[] | undefined);
      return result as PostgresQueryResult<Row>;
    },
    release(error?: Error | boolean) {
      client.release(error);
    },
  };
}

class PausingPool implements PostgresPool {
  private paused = false;

  constructor(
    private readonly pool: Pool,
    private readonly reachedFence: Deferred,
    private readonly releaseFence: Deferred,
  ) {}

  async connect(): Promise<PostgresClient> {
    const client = await this.pool.connect();
    return wrapClient(client, async (queryText) => {
      if (
        !this.paused &&
        queryText.startsWith('INSERT INTO leaf_whatsapp_company.offboarded_platform_users')
      ) {
        this.paused = true;
        this.reachedFence.open();
        await this.releaseFence.promise;
      }
    });
  }
}

class SignalingPool implements PostgresPool {
  constructor(
    private readonly pool: Pool,
    private readonly lockRequested: Deferred,
  ) {}

  async connect(): Promise<PostgresClient> {
    const client = await this.pool.connect();
    return wrapClient(client, async (queryText) => {
      if (
        queryText.includes(
          "pg_advisory_xact_lock(hashtext($1), hashtext('leaf.whatsapp-company.staff-profiles'))",
        )
      ) {
        this.lockRequested.open();
      }
    });
  }
}

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`TIMEOUT:${label}`)), deadlineMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

integration('WhatsApp company-line offboarding PostgreSQL concurrency', () => {
  test('a stale profile link waits for offboarding and is rejected by its durable fence', async () => {
    const tenantId = `synthetic-wa-offboard-${randomUUID()}`;
    const platformUserId = `synthetic-user-${randomUUID()}`;
    const profileId = randomUUID();
    const pool = new Pool({
      connectionString: isolatedDatabaseURL(),
      application_name: `wa-company-offboard:${tenantId}`,
      max: 4,
      connectionTimeoutMillis: deadlineMs,
      query_timeout: deadlineMs,
    });
    const reachedFence = new Deferred();
    const releaseFence = new Deferred();
    const staleWriteLockRequested = new Deferred();
    const offboardingStore = new WhatsAppCompanyLineStore(
      new PausingPool(pool, reachedFence, releaseFence),
    );
    const staffStore = new WhatsAppCompanyLineStore(
      new SignalingPool(pool, staleWriteLockRequested),
    );
    let offboarding: Promise<unknown> | undefined;
    let staleWrite: Promise<unknown> | undefined;
    let schemaBootstrapped = false;

    try {
      await bootstrapWhatsAppCompanyLineSchema(pool);
      schemaBootstrapped = true;
      offboarding = offboardingStore.offboardPlatformUser({
        tenantId,
        platformUserId,
        changedByUserId: 'synthetic-admin',
        reason: 'Synthetic concurrency regression test',
        occurredAt: new Date().toISOString(),
      });
      await bounded(reachedFence.promise, 'offboarding fence pause');
      staleWrite = staffStore.saveStaffProfile({
        tenantId,
        staffProfileId: profileId,
        displayName: 'Synthetic stale assignment',
        platformUserId,
        status: 'active',
        auditId: randomUUID(),
        changedByUserId: 'synthetic-admin',
        reason: 'Synthetic stale admin request',
        occurredAt: new Date().toISOString(),
        sourceReference: 'integration-test:stale-admin-request',
      });
      await bounded(staleWriteLockRequested.promise, 'stale assignment lock request');
      releaseFence.open();

      await expect(bounded(offboarding, 'offboarding commit')).resolves.toEqual({
        deactivatedProfiles: 0,
        unassignedLines: 0,
      });
      await expect(bounded(staleWrite, 'stale assignment rejection')).rejects.toMatchObject({
        code: 'PLATFORM_USER_OFFBOARDED',
      });
      const persisted = await pool.query(
        `SELECT COUNT(*)::int AS count FROM leaf_whatsapp_company.staff_profiles
          WHERE tenant_id=$1 AND platform_user_id=$2 AND status='active'`,
        [tenantId, platformUserId],
      );
      expect(persisted.rows[0]?.count).toBe(0);
    } finally {
      releaseFence.open();
      await Promise.allSettled([offboarding, staleWrite].filter(Boolean) as Promise<unknown>[]);
      try {
        if (schemaBootstrapped) {
          await pool.query(
            `DELETE FROM leaf_whatsapp_company.staff_profile_events WHERE tenant_id=$1`,
            [tenantId],
          );
          await pool.query(`DELETE FROM leaf_whatsapp_company.staff_profiles WHERE tenant_id=$1`, [
            tenantId,
          ]);
          await pool.query(
            `DELETE FROM leaf_whatsapp_company.offboarded_platform_users WHERE tenant_id=$1`,
            [tenantId],
          );
        }
      } finally {
        await pool.end();
      }
    }
  });
});
