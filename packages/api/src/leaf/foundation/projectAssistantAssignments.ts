import type { PostgresPool } from '../whatsapp-company-lines/postgres';

export interface ProjectAssistantMember {
  readonly riverUserId: string;
  readonly leafUserId: string;
  readonly displayName: string;
}

export interface ProjectAssistantAssignment {
  readonly tenantId: string;
  readonly groupId: string;
  readonly riverUserId: string;
  readonly assistantId: string;
  readonly assigned: boolean;
  readonly enabled: boolean;
  readonly revision: number;
  readonly updatedByUserId: string;
  readonly updatedAt: string;
}

export interface ProjectAssistantAssignmentEvent extends ProjectAssistantAssignment {
  readonly eventId: string;
  readonly previousAssigned: boolean | null;
  readonly previousEnabled: boolean | null;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface SetProjectAssistantAssignmentInput {
  readonly tenantId: string;
  readonly groupId: string;
  readonly riverUserId: string;
  readonly assistantId: string;
  readonly assigned: boolean;
  readonly enabled: boolean;
  readonly expectedRevision: number;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly eventId: string;
}

export class ProjectAssistantAssignmentError extends Error {
  constructor(readonly code: 'PROJECT_MEMBERSHIP_REQUIRED' | 'ASSIGNMENT_REVISION_CONFLICT') {
    super(code);
    this.name = 'ProjectAssistantAssignmentError';
  }
}

interface AssignmentRow {
  tenant_id: string;
  group_id: string;
  river_user_id: string;
  assistant_id: string;
  assigned: boolean;
  enabled: boolean;
  revision: number;
  updated_by_user_id: string;
  updated_at: Date | string;
}

function mapAssignment(row: AssignmentRow): ProjectAssistantAssignment {
  return {
    tenantId: row.tenant_id,
    groupId: row.group_id,
    riverUserId: row.river_user_id,
    assistantId: row.assistant_id,
    assigned: row.assigned,
    enabled: row.enabled,
    revision: row.revision,
    updatedByUserId: row.updated_by_user_id,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Foundation is authoritative for the tenant, Project, and verified User IDs in this relation. */
interface AssignmentPool extends PostgresPool {
  query<Row extends object = object>(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export class ProjectAssistantAssignmentStore {
  constructor(private readonly pool: AssignmentPool) {}

  async listMembers(tenantId: string, groupId: string): Promise<ProjectAssistantMember[]> {
    const result = await this.pool.query<{
      river_user_id: string;
      leaf_user_id: string;
      name: string;
    }>(
      `SELECT i.river_user_id, i.leaf_user_id, i.name
       FROM leaf_foundation.memberships m
       JOIN leaf_foundation.identities i USING (tenant_id, river_user_id)
       WHERE m.tenant_id=$1 AND m.group_id=$2 AND m.revoked_at IS NULL
       ORDER BY i.river_user_id`,
      [tenantId, groupId],
    );
    return result.rows.map((row) => ({
      riverUserId: row.river_user_id,
      leafUserId: row.leaf_user_id,
      displayName: row.name,
    }));
  }

  async listAssignments(tenantId: string, groupId: string): Promise<ProjectAssistantAssignment[]> {
    const result = await this.pool.query<AssignmentRow>(
      `SELECT tenant_id, group_id, river_user_id, assistant_id, assigned, enabled,
              revision, updated_by_user_id, updated_at
       FROM leaf_foundation.project_assistant_assignments
       WHERE tenant_id=$1 AND group_id=$2
       ORDER BY river_user_id, assistant_id`,
      [tenantId, groupId],
    );
    return result.rows.map(mapAssignment);
  }

  async listEvents(input: {
    tenantId: string;
    groupId: string;
    riverUserId?: string;
    assistantId?: string;
    limit: number;
  }): Promise<ProjectAssistantAssignmentEvent[]> {
    const result = await this.pool.query<{
      event_id: string;
      tenant_id: string;
      group_id: string;
      river_user_id: string;
      assistant_id: string;
      previous_assigned: boolean | null;
      previous_enabled: boolean | null;
      assigned: boolean;
      enabled: boolean;
      revision: number;
      changed_by_user_id: string;
      reason: string;
      occurred_at: Date | string;
    }>(
      `SELECT event_id, tenant_id, group_id, river_user_id, assistant_id,
              previous_assigned, previous_enabled, assigned, enabled, revision,
              changed_by_user_id, reason, occurred_at
       FROM leaf_foundation.project_assistant_assignment_events
       WHERE tenant_id=$1 AND group_id=$2
         AND ($3::text IS NULL OR river_user_id=$3)
         AND ($4::text IS NULL OR assistant_id=$4)
       ORDER BY occurred_at DESC, event_id DESC LIMIT $5`,
      [
        input.tenantId,
        input.groupId,
        input.riverUserId ?? null,
        input.assistantId ?? null,
        input.limit,
      ],
    );
    return result.rows.map((row) => ({
      eventId: row.event_id,
      tenantId: row.tenant_id,
      groupId: row.group_id,
      riverUserId: row.river_user_id,
      assistantId: row.assistant_id,
      previousAssigned: row.previous_assigned,
      previousEnabled: row.previous_enabled,
      assigned: row.assigned,
      enabled: row.enabled,
      revision: row.revision,
      updatedByUserId: row.changed_by_user_id,
      updatedAt: new Date(row.occurred_at).toISOString(),
      changedByUserId: row.changed_by_user_id,
      reason: row.reason,
      occurredAt: new Date(row.occurred_at).toISOString(),
    }));
  }

  async setAssignment(
    input: SetProjectAssistantAssignmentInput,
  ): Promise<ProjectAssistantAssignment> {
    if (input.enabled && !input.assigned) {
      throw new TypeError('ENABLED_ASSIGNMENT_MUST_BE_ASSIGNED');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const scopeKey = JSON.stringify([
        input.tenantId,
        input.groupId,
        input.riverUserId,
        input.assistantId,
      ]);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scopeKey]);
      const member = await client.query(
        `SELECT 1 FROM leaf_foundation.memberships m
         JOIN leaf_foundation.identities i USING (tenant_id, river_user_id)
         WHERE m.tenant_id=$1 AND m.group_id=$2 AND m.river_user_id=$3
           AND m.revoked_at IS NULL AND i.leaf_user_id IS NOT NULL
         FOR SHARE OF m, i`,
        [input.tenantId, input.groupId, input.riverUserId],
      );
      if (member.rows.length !== 1) {
        throw new ProjectAssistantAssignmentError('PROJECT_MEMBERSHIP_REQUIRED');
      }
      const current = await client.query<AssignmentRow>(
        `SELECT tenant_id, group_id, river_user_id, assistant_id, assigned, enabled,
                revision, updated_by_user_id, updated_at
         FROM leaf_foundation.project_assistant_assignments
         WHERE tenant_id=$1 AND group_id=$2 AND river_user_id=$3 AND assistant_id=$4
         FOR UPDATE`,
        [input.tenantId, input.groupId, input.riverUserId, input.assistantId],
      );
      const existing = current.rows[0];
      const currentRevision = existing?.revision ?? 0;
      if (currentRevision !== input.expectedRevision) {
        throw new ProjectAssistantAssignmentError('ASSIGNMENT_REVISION_CONFLICT');
      }
      if (existing?.assigned === input.assigned && existing.enabled === input.enabled) {
        await client.query('COMMIT');
        return mapAssignment(existing);
      }
      const nextRevision = currentRevision + 1;
      const written = existing
        ? await client.query<AssignmentRow>(
            `UPDATE leaf_foundation.project_assistant_assignments
             SET assigned=$5, enabled=$6, revision=$7, updated_by_user_id=$8,
                 updated_at=clock_timestamp()
             WHERE tenant_id=$1 AND group_id=$2 AND river_user_id=$3 AND assistant_id=$4
             RETURNING tenant_id, group_id, river_user_id, assistant_id, assigned, enabled,
                       revision, updated_by_user_id, updated_at`,
            [
              input.tenantId,
              input.groupId,
              input.riverUserId,
              input.assistantId,
              input.assigned,
              input.enabled,
              nextRevision,
              input.changedByUserId,
            ],
          )
        : await client.query<AssignmentRow>(
            `INSERT INTO leaf_foundation.project_assistant_assignments
             (tenant_id, group_id, river_user_id, assistant_id, assigned, enabled,
              revision, updated_by_user_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING tenant_id, group_id, river_user_id, assistant_id, assigned, enabled,
                       revision, updated_by_user_id, updated_at`,
            [
              input.tenantId,
              input.groupId,
              input.riverUserId,
              input.assistantId,
              input.assigned,
              input.enabled,
              nextRevision,
              input.changedByUserId,
            ],
          );
      const row = written.rows[0];
      if (!row) throw new Error('PROJECT_ASSISTANT_ASSIGNMENT_WRITE_MISSING');
      await client.query(
        `INSERT INTO leaf_foundation.project_assistant_assignment_events
         (event_id, tenant_id, group_id, river_user_id, assistant_id,
          previous_assigned, previous_enabled, assigned, enabled, revision,
          changed_by_user_id, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          input.eventId,
          input.tenantId,
          input.groupId,
          input.riverUserId,
          input.assistantId,
          existing?.assigned ?? null,
          existing?.enabled ?? null,
          input.assigned,
          input.enabled,
          nextRevision,
          input.changedByUserId,
          input.reason,
        ],
      );
      await client.query('COMMIT');
      return mapAssignment(row);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
