import { Client, Pool } from 'pg';
import type { VoiceAdmissionBinding, VoiceAdmissionQueryExecutor } from './admissions';
import { VoiceAdmissionsStore } from './admissions';
import { VoiceSettingsStore } from './settings';

const owner = {
  tenantId: 'tenant-1',
  riverUserId: 'river-1',
  leafUserId: 'leaf-1',
  sessionId: 'session-evidence',
};
const binding = {
  sessionId: '12345678-1234-4234-8234-123456789abc',
  requestId: '87654321-4321-4321-8321-abcdefabcdef',
  conversationId: '906c17f1-c7ad-51d9-97ef-c1f40b9490d1',
  groupId: '764',
  agentId: 'agent-verified',
  endpoint: 'agents',
  model: 'gpt-4o',
  expiresAt: '2026-10-09T10:00:00Z',
};

describe('VoiceAdmissionsStore', () => {
  const pool = new Pool();
  afterAll(async () => pool.end());

  it('durably rotates expired candidates with bounded row locking and the original request ID', async () => {
    const query = jest.spyOn(pool, 'query').mockResolvedValueOnce({
      rows: [{ session_id: binding.sessionId, request_id: binding.requestId }],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    } as never);
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.listExpiredReconciliationCandidates('tenant-1')).resolves.toEqual([
      { sessionId: binding.sessionId, requestId: binding.requestId },
    ]);
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain('expires_at <= clock_timestamp()');
    expect(sql).toContain('closed_at IS NULL');
    expect(sql).toContain('reconciliation_checked_at ASC NULLS FIRST');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('SET reconciliation_checked_at=clock_timestamp()');
    expect(query.mock.calls[0][1]).toEqual(['tenant-1']);
    query.mockRestore();
  });

  it('atomically claims only the same expired request without replacing an active claim', async () => {
    const query = jest.spyOn(pool, 'query').mockResolvedValueOnce({
      rows: [],
      rowCount: 0,
      command: 'UPDATE',
      oid: 0,
      fields: [],
    } as never);
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(
      admissions.claimExpiredReconciliation('tenant-1', binding.sessionId, binding.requestId),
    ).resolves.toEqual({ state: 'busy' });
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain('request_id=$3');
    expect(sql).toContain('expires_at <= clock_timestamp()');
    expect(sql).toContain("close_claimed_at < clock_timestamp()-interval '2 minutes'");
    expect(query.mock.calls[0][1]).toEqual([
      'tenant-1',
      binding.sessionId,
      binding.requestId,
      expect.any(String),
    ]);
    query.mockRestore();
  });

  it('uses the same stale claim rules for all cleanup paths', async () => {
    const query = jest
      .spyOn(pool, 'query')
      .mockResolvedValue({ rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] } as never);
    const admissions = new VoiceAdmissionsStore(pool);
    await admissions.listCleanupDue('tenant-1');
    await admissions.claimCleanup('tenant-1', binding.sessionId);
    expect(String(query.mock.calls[0][0])).toContain(
      "close_claimed_at < clock_timestamp()-interval '2 minutes'",
    );
    expect(String(query.mock.calls[1][0])).toContain(
      "close_claimed_at < clock_timestamp()-interval '2 minutes'",
    );
    expect(String(query.mock.calls[0][0])).toContain('reconciliation_checked_at ASC NULLS FIRST');
    expect(String(query.mock.calls[0][0])).toContain('FOR UPDATE SKIP LOCKED');
    expect(String(query.mock.calls[0][0])).toContain(
      'SET reconciliation_checked_at=clock_timestamp()',
    );
    query.mockRestore();
  });

  it('does not select or claim an admission solely because it expired', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [],
      rowCount: 0,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    const admissions = new VoiceAdmissionsStore(pool);
    await admissions.listCleanupDue('tenant-1');
    await admissions.claimCleanup('tenant-1', binding.sessionId);
    expect(query).toHaveBeenCalledTimes(2);
    for (const [sql, params] of query.mock.calls) {
      expect(String(sql)).not.toMatch(/expires_at\s*<=/);
      expect(String(sql)).toContain('cleanup_pending_at IS NOT NULL');
      expect(String(sql)).toContain('close_claimed_at');
      expect(params?.[0]).toBe('tenant-1');
    }
    query.mockRestore();
  });

  it('adds cleanup and close-claim fields without replacing admission data', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [],
      rowCount: 0,
      command: 'ALTER',
      oid: 0,
      fields: [],
    }));
    const admissions = new VoiceAdmissionsStore(pool);
    await admissions.bootstrap();
    const statements = query.mock.calls.map(([sql]) => String(sql));
    expect(statements[0]).toContain('CREATE TABLE IF NOT EXISTS leaf_foundation.voice_admissions');
    expect(statements).toContain(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS cleanup_pending_at timestamptz',
    );
    expect(statements).toContain(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_claim_token uuid',
    );
    expect(statements).toContain(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_claimed_at timestamptz',
    );
    expect(statements).toContain(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_engine_confirmed_at timestamptz',
    );
    query.mockRestore();
  });

  it('does not persist an admission when the global or Group switch is off', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [],
      rowCount: 0,
      command: 'INSERT',
      oid: 0,
      fields: [],
    }));
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.save(owner, binding)).rejects.toThrow('VOICE_ADMISSION_BINDING_FAILED');
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('voice_global_settings');
    expect(sql).toContain('voice_group_settings');
    expect(sql).toContain('FOR SHARE');
    expect(query.mock.calls[0][1]).toContain('764');
    query.mockRestore();
  });

  it('fails a close when the owner-scoped admission is absent', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [],
      rowCount: 0,
      command: 'UPDATE',
      oid: 0,
      fields: [],
    }));
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.markClosed(owner, binding.sessionId, 'claim-token')).rejects.toThrow(
      'VOICE_ADMISSION_CLOSE_FAILED',
    );
    expect(query.mock.calls[0][0]).toContain('bridge_session_hash=$3');
    query.mockRestore();
  });

  it('lists unclosed admissions for administrative cleanup', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [{ session_id: binding.sessionId }],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.listOpen(owner.tenantId, binding.groupId)).resolves.toEqual([
      binding.sessionId,
    ]);
    expect(query.mock.calls[0][0]).toContain('closed_at IS NULL');
    expect(query.mock.calls[0][1]).toEqual([owner.tenantId, binding.groupId]);
    query.mockRestore();
  });

  it('holds an owner-scoped admission row lock through the event write', async () => {
    const client = Object.assign(new Client(), { release: jest.fn() });
    const poolConnect = jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const poolQuery = jest.spyOn(pool, 'query');
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              session_id: binding.sessionId,
              request_id: binding.requestId,
              conversation_id: binding.conversationId,
              group_id: binding.groupId,
              agent_id: binding.agentId,
              endpoint: binding.endpoint,
              model: binding.model,
              expires_at: new Date(binding.expiresAt),
              closed_at: null,
              cleanup_pending_at: null,
              close_claim_token: null,
            },
          ],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      if (text.includes('voice_global_settings')) {
        return {
          rows: [{ enabled: true }],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      return { rows: [], rowCount: 0, command: text, oid: 0, fields: [] };
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const settings = new VoiceSettingsStore(pool);
    const operation = jest.fn(
      async (lockedBinding: VoiceAdmissionBinding, queryExecutor: VoiceAdmissionQueryExecutor) =>
        settings.isEnabled(owner.tenantId, lockedBinding.groupId, queryExecutor),
    );

    await expect(admissions.withOpenAdmission(owner, binding.sessionId, operation)).resolves.toBe(
      true,
    );

    const statements = query.mock.calls.map(([sql]) => String(sql));
    expect(statements).toEqual([
      'BEGIN',
      expect.stringContaining('FOR UPDATE'),
      expect.stringContaining('voice_global_settings'),
      'COMMIT',
    ]);
    expect(statements[1]).toContain('bridge_session_hash=$3');
    expect(operation).toHaveBeenCalledTimes(1);
    expect(poolConnect).toHaveBeenCalledTimes(1);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(query.mock.invocationCallOrder[1]).toBeLessThan(operation.mock.invocationCallOrder[0]);
    expect(operation.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[2]);
    expect(client.release).toHaveBeenCalledWith(false);
    query.mockRestore();
    jest.restoreAllMocks();
  });

  it('rolls back and releases when a successful admission callback cannot commit', async () => {
    const client = Object.assign(new Client(), { release: jest.fn() });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const commitError = new Error('commit rejected');
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text === 'COMMIT') throw commitError;
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              session_id: binding.sessionId,
              request_id: binding.requestId,
              conversation_id: binding.conversationId,
              group_id: binding.groupId,
              agent_id: binding.agentId,
              endpoint: binding.endpoint,
              model: binding.model,
              expires_at: new Date(binding.expiresAt),
              closed_at: null,
              cleanup_pending_at: null,
              close_claim_token: null,
            },
          ],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      return { rows: [], rowCount: 0, command: text, oid: 0, fields: [] };
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const operation = jest.fn(async () => 'engine-grant');

    await expect(admissions.withOpenAdmission(owner, binding.sessionId, operation)).rejects.toBe(
      commitError,
    );

    expect(query.mock.calls.map(([sql]) => String(sql))).toEqual([
      'BEGIN',
      expect.stringContaining('FOR UPDATE'),
      'COMMIT',
      'ROLLBACK',
    ]);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(false);
    query.mockRestore();
    jest.restoreAllMocks();
  });

  it('does not run an event write while a close claim owns the admission row', async () => {
    const client = Object.assign(new Client(), { release: jest.fn() });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              session_id: binding.sessionId,
              request_id: binding.requestId,
              conversation_id: binding.conversationId,
              group_id: binding.groupId,
              agent_id: binding.agentId,
              endpoint: binding.endpoint,
              model: binding.model,
              expires_at: new Date(binding.expiresAt),
              closed_at: null,
              cleanup_pending_at: null,
              close_claim_token: 'active-close-claim',
            },
          ],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      return { rows: [], rowCount: 0, command: text, oid: 0, fields: [] };
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const operation = jest.fn(async () => undefined);

    await expect(admissions.withOpenAdmission(owner, binding.sessionId, operation)).rejects.toThrow(
      'VOICE_ADMISSION_CLOSE_IN_PROGRESS',
    );

    expect(operation).not.toHaveBeenCalled();
    expect(query.mock.calls.map(([sql]) => String(sql))).toEqual([
      'BEGIN',
      expect.stringContaining('FOR UPDATE'),
      'ROLLBACK',
    ]);
    expect(client.release).toHaveBeenCalledWith(false);
    query.mockRestore();
    jest.restoreAllMocks();
  });

  it('allows journal writes during close while keeping the admission row locked', async () => {
    const client = Object.assign(new Client(), { release: jest.fn() });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              session_id: binding.sessionId,
              request_id: binding.requestId,
              conversation_id: binding.conversationId,
              group_id: binding.groupId,
              agent_id: binding.agentId,
              endpoint: binding.endpoint,
              model: binding.model,
              expires_at: new Date(binding.expiresAt),
              closed_at: null,
              cleanup_pending_at: null,
              close_claim_token: 'active-close-claim',
            },
          ],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      return { rows: [], rowCount: 0, command: text, oid: 0, fields: [] };
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const operation = jest.fn(async () => undefined);

    await expect(
      admissions.withJournalAdmission(owner, binding.sessionId, operation),
    ).resolves.toBeUndefined();

    expect(operation).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.map(([sql]) => String(sql))).toEqual([
      'BEGIN',
      expect.stringContaining('FOR UPDATE'),
      'COMMIT',
    ]);
    expect(client.release).toHaveBeenCalledWith(false);
    query.mockRestore();
    jest.restoreAllMocks();
  });

  it('preserves both failures and destroys the connection when rollback fails', async () => {
    const client = Object.assign(new Client(), { release: jest.fn() });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const rollbackError = new Error('rollback failed');
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text === 'ROLLBACK') throw rollbackError;
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [
            {
              session_id: binding.sessionId,
              request_id: binding.requestId,
              conversation_id: binding.conversationId,
              group_id: binding.groupId,
              agent_id: binding.agentId,
              endpoint: binding.endpoint,
              model: binding.model,
              expires_at: new Date(binding.expiresAt),
              closed_at: null,
              cleanup_pending_at: null,
              close_claim_token: null,
            },
          ],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        };
      }
      return { rows: [], rowCount: 0, command: text, oid: 0, fields: [] };
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const operationError = new Error('journal append failed');

    await expect(
      admissions.withOpenAdmission(owner, binding.sessionId, async () => {
        throw operationError;
      }),
    ).rejects.toMatchObject({
      code: 'VOICE_ADMISSION_EVENT_TRANSACTION_FAILED',
      operationError,
      rollbackError,
    });

    expect(client.release).toHaveBeenCalledWith(true);
    query.mockRestore();
    jest.restoreAllMocks();
  });

  it('treats an already closed admission as Engine-close confirmation after reconciliation', async () => {
    const query = jest
      .spyOn(pool, 'query')
      .mockImplementationOnce(async () => ({
        rows: [],
        rowCount: 0,
        command: 'UPDATE',
        oid: 0,
        fields: [],
      }))
      .mockImplementationOnce(async () => ({
        rows: [{ '?column?': 1 }],
        rowCount: 1,
        command: 'SELECT',
        oid: 0,
        fields: [],
      }));
    const admissions = new VoiceAdmissionsStore(pool);

    await expect(
      admissions.markEngineClosed(owner, binding.sessionId, 'stale-claim'),
    ).resolves.toBeUndefined();

    expect(query.mock.calls[1][0]).toContain('closed_at IS NOT NULL');
    query.mockRestore();
  });

  it('treats an already closed tenant admission as Engine-close confirmation after reconciliation', async () => {
    const query = jest
      .spyOn(pool, 'query')
      .mockImplementationOnce(async () => ({
        rows: [],
        rowCount: 0,
        command: 'UPDATE',
        oid: 0,
        fields: [],
      }))
      .mockImplementationOnce(async () => ({
        rows: [{ '?column?': 1 }],
        rowCount: 1,
        command: 'SELECT',
        oid: 0,
        fields: [],
      }));
    const admissions = new VoiceAdmissionsStore(pool);

    await expect(
      admissions.markEngineClosedForTenant('tenant-1', binding.sessionId, 'stale-claim'),
    ).resolves.toBeUndefined();

    expect(query.mock.calls[1][0]).toContain('tenant_id=$1 AND session_id=$2');
    expect(query.mock.calls[1][0]).toContain('closed_at IS NOT NULL');
    query.mockRestore();
  });

  it('claims a close with one atomic owner-scoped update', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (String(sql).includes('RETURNING session_id')) {
        return {
          rows: [{ session_id: binding.sessionId }],
          rowCount: 1,
          command: 'UPDATE',
          oid: 0,
          fields: [],
        };
      }
      throw new Error('unexpected query');
    });
    const admissions = new VoiceAdmissionsStore(pool);
    const claim = await admissions.claimClose(owner, binding.sessionId);
    expect(claim).toMatchObject({ state: 'claimed', token: expect.any(String) });
    expect(query.mock.calls[0][0]).toContain('close_claim_token IS NULL');
    expect(query.mock.calls[0][0]).toContain('bridge_session_hash=$3');
    query.mockRestore();
  });

  it('records an unclosed cleanup-only admission without requiring feature switches', async () => {
    const query = jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('INSERT INTO leaf_foundation.voice_admissions')) {
        expect(text).not.toContain('voice_global_settings');
        expect(text).not.toContain('voice_group_settings');
        return {
          rows: [],
          rowCount: 1,
          command: 'INSERT',
          oid: 0,
          fields: [],
        };
      }
      if (text.includes('RETURNING session_id')) {
        expect(text).toContain('cleanup_pending_at=COALESCE');
        expect(text).toContain('close_claim_token=COALESCE');
        return {
          rows: [{ session_id: binding.sessionId }],
          rowCount: 1,
          command: 'UPDATE',
          oid: 0,
          fields: [],
        };
      }
      throw new Error('unexpected query');
    });
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.saveForCleanup(owner, binding)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2);
    query.mockRestore();
  });

  it('does not claim a session already claimed by another close request', async () => {
    const query = jest
      .spyOn(pool, 'query')
      .mockImplementationOnce(async () => ({
        rows: [],
        rowCount: 0,
        command: 'UPDATE',
        oid: 0,
        fields: [],
      }))
      .mockImplementationOnce(async () => ({
        rows: [
          { closed_at: null, close_claim_token: 'existing-claim', close_engine_confirmed_at: null },
        ],
        rowCount: 1,
        command: 'SELECT',
        oid: 0,
        fields: [],
      }));
    const admissions = new VoiceAdmissionsStore(pool);
    await expect(admissions.claimClose(owner, binding.sessionId)).resolves.toEqual({
      state: 'busy',
    });
    expect(query.mock.calls[0][0]).toContain('close_claim_token IS NULL');
    query.mockRestore();
  });
});
