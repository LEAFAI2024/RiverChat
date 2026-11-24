import type { PostgresClient } from '../whatsapp-company-lines/postgres';
import {
  ProjectAssistantAssignmentError,
  ProjectAssistantAssignmentStore,
} from './projectAssistantAssignments';

const scope = {
  tenantId: 'tenant-a',
  groupId: '764',
  riverUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  assistantId: 'agent-a',
  changedByUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
  eventId: '11111111-1111-4111-8111-111111111111',
  reason: 'Approved assignment',
};

function setup(input: { member?: boolean; currentRevision?: number } = {}) {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let current: Record<string, unknown> | undefined =
    input.currentRevision === undefined
      ? undefined
      : {
          tenant_id: scope.tenantId,
          group_id: scope.groupId,
          river_user_id: scope.riverUserId,
          assistant_id: scope.assistantId,
          assigned: false,
          enabled: false,
          revision: input.currentRevision,
          updated_by_user_id: 'previous-admin',
          updated_at: new Date('2026-11-24T00:00:00.000Z'),
        };
  const client = {
    query: jest.fn(async (sql: string, values?: unknown[]) => {
      statements.push({ sql, values });
      if (sql.includes('FROM leaf_foundation.memberships')) {
        return { rows: input.member === false ? [] : [{ '?column?': 1 }] };
      }
      if (sql.includes('FROM leaf_foundation.project_assistant_assignments')) {
        return { rows: current ? [current] : [] };
      }
      if (sql.includes('INSERT INTO leaf_foundation.project_assistant_assignments')) {
        const [
          tenant_id,
          group_id,
          river_user_id,
          assistant_id,
          assigned,
          enabled,
          revision,
          updated_by_user_id,
        ] = values ?? [];
        current = {
          tenant_id,
          group_id,
          river_user_id,
          assistant_id,
          assigned,
          enabled,
          revision,
          updated_by_user_id,
          updated_at: new Date('2026-11-25T00:00:00.000Z'),
        };
        return { rows: [current] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = {
    connect: jest.fn(async () => client),
    query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
  };
  const store = new ProjectAssistantAssignmentStore(pool as never);
  return { store, client: client as unknown as PostgresClient, pool, statements };
}

describe('ProjectAssistantAssignmentStore', () => {
  it('writes the stable composite IDs, revision, status and audit event in one transaction', async () => {
    const { store, client, statements } = setup();

    const saved = await store.setAssignment({
      ...scope,
      assigned: true,
      enabled: false,
      expectedRevision: 0,
    });

    expect(saved).toMatchObject({
      tenantId: scope.tenantId,
      groupId: scope.groupId,
      riverUserId: scope.riverUserId,
      assistantId: scope.assistantId,
      assigned: true,
      enabled: false,
      revision: 1,
      updatedByUserId: scope.changedByUserId,
    });
    expect(statements[0]?.sql).toBe('BEGIN');
    expect(statements.find(({ sql }) => sql.includes('pg_advisory_xact_lock'))?.values).toEqual([
      JSON.stringify([scope.tenantId, scope.groupId, scope.riverUserId, scope.assistantId]),
    ]);
    expect(
      statements.find(({ sql }) => sql.includes('FROM leaf_foundation.memberships'))?.values,
    ).toEqual([scope.tenantId, scope.groupId, scope.riverUserId]);
    const audit = statements.find(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.project_assistant_assignment_events'),
    );
    expect(audit?.values).toEqual([
      scope.eventId,
      scope.tenantId,
      scope.groupId,
      scope.riverUserId,
      scope.assistantId,
      null,
      null,
      true,
      false,
      1,
      scope.changedByUserId,
      scope.reason,
    ]);
    expect(statements[statements.length - 1]?.sql).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('keeps assignment and audit writes tenant and Project scoped', async () => {
    const { store, pool } = setup();
    const result = await store.listAssignments(scope.tenantId, scope.groupId);
    expect(result).toEqual([]);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE tenant_id=$1 AND group_id=$2'),
      [scope.tenantId, scope.groupId],
    );
  });

  it('rejects a removed or cross Project member without writing either table', async () => {
    const { store, statements } = setup({ member: false });

    await expect(
      store.setAssignment({ ...scope, assigned: true, enabled: false, expectedRevision: 0 }),
    ).rejects.toBeInstanceOf(ProjectAssistantAssignmentError);
    expect(
      statements.some(({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.project_assistant_assignments'),
      ),
    ).toBe(false);
    expect(
      statements.some(({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.project_assistant_assignment_events'),
      ),
    ).toBe(false);
    expect(statements[statements.length - 1]?.sql).toBe('ROLLBACK');
  });

  it('uses optimistic revisions and makes enabled imply assigned', async () => {
    const stale = setup({ currentRevision: 3 });
    await expect(
      stale.store.setAssignment({ ...scope, assigned: true, enabled: true, expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_REVISION_CONFLICT' });
    expect(
      stale.statements.some(({ sql }) =>
        sql.includes('INSERT INTO leaf_foundation.project_assistant_assignment_events'),
      ),
    ).toBe(false);
    expect(stale.statements[stale.statements.length - 1]?.sql).toBe('ROLLBACK');

    const invalid = setup();
    await expect(
      invalid.store.setAssignment({
        ...scope,
        assigned: false,
        enabled: true,
        expectedRevision: 0,
      }),
    ).rejects.toThrow('ENABLED_ASSIGNMENT_MUST_BE_ASSIGNED');
    expect(invalid.statements).toEqual([]);
  });
});
