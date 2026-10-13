import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import { createWhatsAppCompanyLineAnalysisWorkItem } from './analysis';
import type { IdentifiedWhatsAppCompanyLine } from './types';
import {
  WhatsAppCompanyLineAnalysisStore,
  type WhatsAppCompanyLineAnalysisCheckpoint,
  type WhatsAppCompanyLineAnalysisCheckpointUpdate,
  type WhatsAppCompanyLineAnalysisLease,
} from './analysis-store';

interface QueryCall {
  readonly text: string;
  readonly values: unknown[] | undefined;
}

interface FakeResponse {
  readonly rows: object[];
  readonly rowCount: number | null;
}

type FakeAnswer =
  FakeResponse | Error | ((text: string, values: unknown[] | undefined) => FakeResponse);

class FakePostgresPool implements PostgresPool {
  readonly calls: QueryCall[] = [];
  private readonly answers: FakeAnswer[] = [];

  answer(response: FakeAnswer): void {
    this.answers.push(response);
  }

  connect(): Promise<PostgresClient> {
    return Promise.resolve({
      query: async <Row extends object = object>(
        text: string,
        values?: unknown[],
      ): Promise<PostgresQueryResult<Row>> => {
        this.calls.push({ text, values });
        const answer = this.answers.shift();
        if (answer === undefined) {
          throw new Error('Fake PostgreSQL response was not configured');
        }
        if (answer instanceof Error) {
          throw answer;
        }
        const response = typeof answer === 'function' ? answer(text, values) : answer;
        return { rows: response.rows as Row[], rowCount: response.rowCount };
      },
      release: () => undefined,
    });
  }
}

const line: IdentifiedWhatsAppCompanyLine = {
  tenantId: 'tenant-a',
  lineId: '00000000-0000-4000-8000-000000000010',
  identityGeneration: 2,
  lifecycle: 'disconnected',
  phoneIdentity: {
    e164PhoneNumber: '+60123456789',
    evidence: {
      verificationStatus: 'verified',
      tenantId: 'tenant-a',
      lineId: '00000000-0000-4000-8000-000000000010',
      identityGeneration: 2,
      providerAccountReference: 'provider-account-a',
      observedPhoneNumber: '+60123456789',
      observedAt: '2026-10-11T10:00:00.000Z',
      sourceKind: 'provider_auth_status',
      sourceReference: 'session-observation-1',
      verifiedAt: '2026-10-11T10:01:00.000Z',
      verifiedByUserId: 'admin-1',
      verificationReference: 'approval-1',
    },
  },
};

const workInput = {
  line,
  pipelineId: 'company-analysis-v1',
  sourceKind: 'message' as const,
  sourceId: 'message-source-1',
  sourceRevision: 'revision-5',
  operation: 'upsert' as const,
  sourceObservedAt: '2026-10-11T10:02:00.000Z',
};

const workItem = createWhatsAppCompanyLineAnalysisWorkItem(workInput);

const lease: WhatsAppCompanyLineAnalysisLease = {
  tenantId: line.tenantId,
  lineId: line.lineId,
  identityGeneration: line.identityGeneration,
  workItemId: workItem.workItemId,
  leaseToken: '00000000-0000-4000-8000-000000000099',
};

const checkpointKey = {
  tenantId: line.tenantId,
  lineId: line.lineId,
  identityGeneration: line.identityGeneration,
  pipelineId: 'company-analysis-v1',
};

const checkpointUpdate: WhatsAppCompanyLineAnalysisCheckpointUpdate = {
  ...checkpointKey,
  expectedVersion: '0',
  sourceCursor: 'opaque:cursor/%2F-unchanged',
  coverageStartedAt: '2026-10-11T00:00:00.000Z',
  coverageThrough: '2026-10-11T10:00:00.000Z',
  processedWorkCountDelta: '3',
};

function checkpointRow(overrides: Partial<WhatsAppCompanyLineAnalysisCheckpoint> = {}): object {
  const checkpoint: WhatsAppCompanyLineAnalysisCheckpoint = {
    ...checkpointKey,
    checkpointVersion: '1',
    sourceCursor: checkpointUpdate.sourceCursor,
    coverageStartedAt: checkpointUpdate.coverageStartedAt,
    coverageThrough: checkpointUpdate.coverageThrough,
    processedWorkCount: '3',
    ...overrides,
  };
  return {
    tenant_id: checkpoint.tenantId,
    line_id: checkpoint.lineId,
    identity_generation: checkpoint.identityGeneration,
    pipeline_id: checkpoint.pipelineId,
    checkpoint_version: checkpoint.checkpointVersion,
    source_cursor: checkpoint.sourceCursor,
    coverage_started_at: checkpoint.coverageStartedAt,
    coverage_through: checkpoint.coverageThrough,
    processed_work_count: checkpoint.processedWorkCount,
  };
}

function claimedWorkRow(leaseToken: string, workerId: string): object {
  return {
    tenant_id: line.tenantId,
    line_id: line.lineId,
    identity_generation: line.identityGeneration,
    work_item_id: workItem.workItemId,
    pipeline_id: workItem.pipelineId,
    source_kind: workItem.sourceKind,
    source_id: workItem.sourceId,
    source_revision: workItem.sourceRevision,
    operation: workItem.operation,
    source_observed_at: new Date(workItem.sourceObservedAt),
    attempt_count: 3,
    lease_worker_id: workerId,
    lease_token: leaseToken,
    lease_expires_at: new Date('2026-10-11T10:20:00.000Z'),
  };
}

describe('WhatsApp company-line analysis store', () => {
  it('enqueues idempotently within the explicit tenant and stores only source metadata', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [{ work_item_id: workItem.workItemId }], rowCount: 1 });
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.enqueue(line.tenantId, workInput)).resolves.toBe('inserted');
    await expect(store.enqueue(line.tenantId, workInput)).resolves.toBe('already_exists');

    expect(pool.calls).toHaveLength(2);
    expect(pool.calls[0]?.text).toContain(
      'ON CONFLICT (tenant_id, line_id, identity_generation, work_item_id) DO NOTHING',
    );
    expect(pool.calls[0]?.values).toEqual([
      line.tenantId,
      line.lineId,
      line.identityGeneration,
      workItem.workItemId,
      workItem.pipelineId,
      workItem.sourceKind,
      workItem.sourceId,
      workItem.sourceRevision,
      workItem.operation,
      workItem.sourceObservedAt,
    ]);
    expect(pool.calls[0]?.text).not.toMatch(/body|message_text|assigned_staff|session/i);
  });

  it('rejects a tenant scope mismatch before touching PostgreSQL', async () => {
    const pool = new FakePostgresPool();
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.enqueue('tenant-b', workInput)).rejects.toThrow(
      'IDENTITY_EVIDENCE_SCOPE_MISMATCH',
    );
    expect(pool.calls).toHaveLength(0);
  });

  it('claims tenant work without staff or connection joins and recovers an expired lease', async () => {
    const pool = new FakePostgresPool();
    pool.answer((_text, values) => {
      const token = values?.[2];
      const workerId = values?.[1];
      if (typeof token !== 'string' || typeof workerId !== 'string') {
        throw new Error('Claim query omitted its lease token or worker id');
      }
      return { rows: [claimedWorkRow(token, workerId)], rowCount: 1 };
    });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    const claimed = await store.claimNext(line.tenantId, 'worker-a', 30_000);

    expect(claimed).toMatchObject({
      ...workItem,
      attemptCount: 3,
      leaseWorkerId: 'worker-a',
      leaseExpiresAt: '2026-10-11T10:20:00.000Z',
    });
    expect(claimed?.leaseToken).toMatch(/^[\da-f-]{36}$/i);
    expect(pool.calls[0]?.values?.[0]).toBe(line.tenantId);
    expect(pool.calls[0]?.text).toContain('FOR UPDATE SKIP LOCKED');
    expect(pool.calls[0]?.text).toContain(
      "state = 'processing' AND lease_expires_at <= clock_timestamp()",
    );
    expect(pool.calls[0]?.text).toContain('attempt_count = item.attempt_count + 1');
    expect(pool.calls[0]?.text).not.toMatch(/staff_profiles|assigned_staff|connection_session/i);
  });

  it('does not make terminally failed rows eligible for automatic claims', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.claimNext(line.tenantId, 'worker-a', 5_000)).resolves.toBeNull();

    const claimSql = pool.calls[0]?.text ?? '';
    expect(claimSql).toContain("state = 'queued' AND available_at <= clock_timestamp()");
    expect(claimSql).toContain("state = 'processing' AND lease_expires_at <= clock_timestamp()");
    expect(claimSql).not.toContain("'failed'");
  });

  it('requeues a failed item only with an explicit tenant-scoped state and attempt CAS', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [{ work_item_id: lease.workItemId }], rowCount: 1 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);
    const failed = {
      tenantId: lease.tenantId,
      lineId: lease.lineId,
      identityGeneration: lease.identityGeneration,
      workItemId: lease.workItemId,
      attemptCount: 3,
      lastErrorCode: 'SOURCE_UNAVAILABLE' as const,
    };

    await expect(store.retryFailed(failed, '2026-10-11T10:30:00.000Z')).resolves.toBeUndefined();

    const call = pool.calls[0];
    expect(call?.text).toContain("SET state = 'queued'");
    expect(call?.text).toContain("state = 'failed' AND attempt_count = $6");
    expect(call?.text).toContain('last_error_code = $7');
    expect(call?.text).toContain('WHERE tenant_id = $1');
    expect(call?.values).toEqual([
      failed.tenantId,
      failed.lineId,
      failed.identityGeneration,
      failed.workItemId,
      '2026-10-11T10:30:00.000Z',
      3,
      'SOURCE_UNAVAILABLE',
    ]);
  });

  it('rejects stale or invalid failed-item retry requests', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);
    const failed = {
      tenantId: lease.tenantId,
      lineId: lease.lineId,
      identityGeneration: lease.identityGeneration,
      workItemId: lease.workItemId,
      attemptCount: 3,
      lastErrorCode: 'SOURCE_UNAVAILABLE' as const,
    };

    await expect(store.retryFailed(failed, '2026-10-11T10:30:00.000Z')).rejects.toThrow(
      'ANALYSIS_WORK_LEASE_CONFLICT',
    );
    await expect(
      store.retryFailed({ ...failed, lastErrorCode: 'customer data' as never }, 'not-a-time'),
    ).rejects.toThrow('ANALYSIS_WORK_INVALID');
    expect(pool.calls).toHaveLength(1);
  });

  it('returns null when no tenant-scoped work is claimable', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.claimNext(line.tenantId, 'worker-a', 5_000)).resolves.toBeNull();
    expect(pool.calls[0]?.text).toContain('WHERE tenant_id = $1');
  });

  it('guards completion, failure, and retry by tenant key, live lease token, and lease expiry', async () => {
    const pool = new FakePostgresPool();
    for (let index = 0; index < 3; index += 1) {
      pool.answer({ rows: [{ work_item_id: lease.workItemId }], rowCount: 1 });
    }
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await store.complete(lease);
    await store.fail(lease, 'customer phone number leaked in raw error text');
    await store.retry(lease, '2026-10-11T10:30:00.000Z', 'SOURCE_UNAVAILABLE');

    expect(pool.calls[0]?.text).toContain("state = 'completed'");
    expect(pool.calls[0]?.text).toContain('last_error_code = NULL');
    expect(pool.calls[1]?.text).toContain("state = 'failed'");
    expect(pool.calls[1]?.values?.[5]).toBe('ANALYSIS_FAILED');
    expect(pool.calls[1]?.values).not.toContain('customer phone number leaked in raw error text');
    expect(pool.calls[2]?.text).toContain("state = 'queued'");
    expect(pool.calls[2]?.values?.[5]).toBe('2026-10-11T10:30:00.000Z');
    expect(pool.calls[2]?.values?.[6]).toBe('SOURCE_UNAVAILABLE');
    for (const call of pool.calls) {
      expect(call.text).toContain('WHERE tenant_id = $1');
      expect(call.text).toContain('lease_token = $5::uuid');
      expect(call.text).toContain('lease_expires_at > clock_timestamp()');
      expect(call.values?.slice(0, 5)).toEqual([
        lease.tenantId,
        lease.lineId,
        lease.identityGeneration,
        lease.workItemId,
        lease.leaseToken,
      ]);
    }
  });

  it('rejects stale lease tokens and invalid retry timestamps without reporting success', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.complete(lease)).rejects.toThrow('ANALYSIS_WORK_LEASE_CONFLICT');
    await expect(store.retry(lease, 'not-a-time', 'SOURCE_UNAVAILABLE')).rejects.toThrow(
      'ANALYSIS_WORK_INVALID',
    );
    expect(pool.calls).toHaveLength(1);
  });

  it('reads a checkpoint using the complete tenant-owned key', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [checkpointRow()], rowCount: 1 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.getCheckpoint(checkpointKey)).resolves.toMatchObject({
      ...checkpointKey,
      checkpointVersion: '1',
      sourceCursor: checkpointUpdate.sourceCursor,
      processedWorkCount: '3',
    });
    expect(pool.calls[0]?.text).toContain(
      'WHERE tenant_id = $1 AND line_id = $2 AND identity_generation = $3 AND pipeline_id = $4',
    );
    expect(pool.calls[0]?.values).toEqual([
      line.tenantId,
      line.lineId,
      line.identityGeneration,
      checkpointKey.pipelineId,
    ]);
  });

  it('returns null when a checkpoint has not been initialized', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [], rowCount: 0 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.getCheckpoint(checkpointKey)).resolves.toBeNull();
  });

  it('compare-and-sets opaque cursor and coverage while accumulating processed work count', async () => {
    const pool = new FakePostgresPool();
    pool.answer({ rows: [checkpointRow()], rowCount: 1 });
    const store = new WhatsAppCompanyLineAnalysisStore(pool);

    await expect(store.compareAndSetCheckpoint(checkpointUpdate)).resolves.toMatchObject({
      checkpointVersion: '1',
      sourceCursor: 'opaque:cursor/%2F-unchanged',
      coverageStartedAt: checkpointUpdate.coverageStartedAt,
      coverageThrough: checkpointUpdate.coverageThrough,
      processedWorkCount: '3',
    });

    const call = pool.calls[0];
    expect(call?.text).toContain('WHERE $5::bigint = 0');
    expect(call?.text).toContain('analysis_checkpoints.checkpoint_version = $5::bigint');
    expect(call?.text).toContain('analysis_checkpoints.processed_work_count +');
    expect(call?.values).toEqual([
      checkpointKey.tenantId,
      checkpointKey.lineId,
      checkpointKey.identityGeneration,
      checkpointKey.pipelineId,
      '0',
      'opaque:cursor/%2F-unchanged',
      checkpointUpdate.coverageStartedAt,
      checkpointUpdate.coverageThrough,
      '3',
    ]);
  });

  it('fails checkpoint compare-and-set conflicts and refuses malformed cursors or intervals', async () => {
    const conflictPool = new FakePostgresPool();
    conflictPool.answer({ rows: [], rowCount: 0 });
    const conflictStore = new WhatsAppCompanyLineAnalysisStore(conflictPool);
    await expect(conflictStore.compareAndSetCheckpoint(checkpointUpdate)).rejects.toThrow(
      'DATABASE_WRITE_CONFLICT',
    );

    const invalidPool = new FakePostgresPool();
    const invalidStore = new WhatsAppCompanyLineAnalysisStore(invalidPool);
    await expect(
      invalidStore.compareAndSetCheckpoint({ ...checkpointUpdate, sourceCursor: '' }),
    ).rejects.toThrow('ANALYSIS_CHECKPOINT_INVALID');
    await expect(
      invalidStore.compareAndSetCheckpoint({
        ...checkpointUpdate,
        coverageStartedAt: '2026-10-12T00:00:00.000Z',
        coverageThrough: '2026-10-11T00:00:00.000Z',
      }),
    ).rejects.toThrow('ANALYSIS_CHECKPOINT_INVALID');
    await expect(
      invalidStore.compareAndSetCheckpoint({ ...checkpointUpdate, processedWorkCountDelta: '-1' }),
    ).rejects.toThrow('ANALYSIS_CHECKPOINT_INVALID');
    expect(invalidPool.calls).toHaveLength(0);
  });
});
