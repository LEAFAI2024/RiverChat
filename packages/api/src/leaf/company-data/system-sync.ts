import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  CompanyFormCatalogEntry,
  CompanyFormDefinition,
  CompanyFormSnapshot,
  CompanyFormSqlRow,
} from './types';
import type { AuthContext } from '../foundation/types';
import { FoundationError, validateContext } from '../foundation/types';
import { submissionHash } from './submission-hash';
import { LeafCompanyFormClient } from './client';

const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const retryIntervalMs = 5 * 60 * 1000;
const syncIntervalMs = 12 * 60 * 60 * 1000;
const formKindSchema = z.enum(['business_operating_hours', 'vendor_registration']);

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function statusCode(error: unknown): string {
  return error instanceof FoundationError ? error.code : 'WIKI_FORM_SYNC_FAILED';
}

function isoTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new FoundationError('INVALID_STORED_WIKI_FORM');
  return date.toISOString();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPreview(source: string | null, platform: string | null): boolean {
  return [source, platform].some(
    (value) => value?.normalize('NFKC').trim().toLowerCase() === 'form-preview',
  );
}

export interface CompanyFormSyncStatus {
  lastAttemptStatus: 'running' | 'completed' | 'partial' | 'failed' | null;
  lastAttemptAt: string | null;
  lastCompletedAt: string | null;
  sourceCompleteness: 'complete' | 'not_established';
  formCount: number;
  submissionCount: number;
}

/** System-owned Group mirror of Wiki application form definitions and submissions. */
export class LeafCompanyFormSync {
  private stopping = false;

  constructor(
    private readonly pool: Pool,
    private readonly tenantId: string,
    private readonly client: LeafCompanyFormClient,
  ) {
    if (!tenantId.trim()) throw new FoundationError('INVALID_WIKI_TENANT');
  }

  stop(): void {
    this.stopping = true;
  }

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.application_form_sync_runs (
      run_id uuid PRIMARY KEY, tenant_id text NOT NULL, group_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('running','completed','partial','failed')),
      source_completeness text NOT NULL CHECK (source_completeness IN ('complete','not_established')),
      form_count integer NOT NULL DEFAULT 0, submission_count integer NOT NULL DEFAULT 0,
      error_code text, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      finished_at timestamptz
    )`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS application_form_sync_runs_due_lookup
      ON leaf_foundation.application_form_sync_runs (tenant_id,group_id,started_at DESC)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.application_form_catalog (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      title text NOT NULL, submission_count integer NOT NULL CHECK (submission_count >= 0),
      schema_json text NOT NULL, schema_hash text NOT NULL, source_read_at timestamptz NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.application_form_catalog
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS application_form_catalog_group_lookup
      ON leaf_foundation.application_form_catalog (tenant_id,group_id,active,title)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.application_forms (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      title text NOT NULL,
      form_kind text NOT NULL CHECK (form_kind IN ('business_operating_hours','vendor_registration')),
      submission_count integer NOT NULL CHECK (submission_count >= 0),
      schema_json text NOT NULL, schema_hash text NOT NULL,
      source_read_at timestamptz NOT NULL, active boolean NOT NULL DEFAULT true,
      last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.application_forms
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS application_forms_group_lookup
      ON leaf_foundation.application_forms (tenant_id,group_id,form_kind,active)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.application_form_submissions (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      submission_id text NOT NULL, form_title text NOT NULL,
      form_kind text NOT NULL CHECK (form_kind IN ('business_operating_hours','vendor_registration')),
      submitted_at timestamptz NOT NULL, source text, platform text,
      record_status text NOT NULL CHECK (record_status IN ('submitted','preview')),
      data_json text NOT NULL, source_hash text NOT NULL,
      source_read_at timestamptz NOT NULL, active boolean NOT NULL DEFAULT true,
      last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id,submission_id),
      FOREIGN KEY (tenant_id,group_id,thread_id,form_id)
        REFERENCES leaf_foundation.application_forms (tenant_id,group_id,thread_id,form_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.application_form_submissions
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS application_form_submissions_query
      ON leaf_foundation.application_form_submissions
        (tenant_id,group_id,form_kind,record_status,submitted_at DESC)`);
  }

  async dueGroups(): Promise<string[]> {
    const result = await this.pool.query<{ group_id: string }>(
      `SELECT group_id FROM (
         SELECT m.group_id,
           (SELECT MAX(r.started_at) FROM leaf_foundation.application_form_sync_runs r
            WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id) AS latest_started_at
         FROM leaf_foundation.memberships m
         WHERE m.tenant_id=$1 AND m.revoked_at IS NULL
           AND m.group_id ~ '^[1-9][0-9]*$'
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.application_form_sync_runs r
             WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id
               AND r.started_at>clock_timestamp()-($2::bigint * interval '1 millisecond')
           )
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.application_form_sync_runs r
             WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id
               AND r.status='completed'
               AND r.finished_at>clock_timestamp()-($3::bigint * interval '1 millisecond')
           )
         GROUP BY m.tenant_id,m.group_id
       ) due_groups
       ORDER BY latest_started_at NULLS FIRST, group_id
       LIMIT 10`,
      [this.tenantId, retryIntervalMs, syncIntervalMs],
    );
    return result.rows.map((row) => row.group_id);
  }

  async syncDueGroups(): Promise<void> {
    let failed = false;
    for (const groupId of await this.dueGroups()) {
      if (this.stopping) break;
      try {
        const status = await this.syncGroup(groupId);
        if (status === 'partial' || status === 'failed') failed = true;
      } catch {
        failed = true;
      }
    }
    if (failed) throw new FoundationError('WIKI_FORM_SYNC_FAILED');
  }

  async syncGroup(groupId: string): Promise<'completed' | 'partial' | 'failed' | 'skipped'> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    if (this.stopping) return 'skipped';
    const lock = await this.pool.connect();
    const lockKey = `${this.tenantId}:${groupId}`;
    let acquired = false;
    let runId: string | null = null;
    try {
      const result = await lock.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext('leaf.application.form.sync'),hashtext($1)) AS locked`,
        [lockKey],
      );
      acquired = result.rows[0]?.locked === true;
      if (!acquired) return 'skipped';
      if (this.stopping) return 'skipped';
      const authorized = await lock.query(
        `SELECT 1 FROM leaf_foundation.memberships
         WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL LIMIT 1`,
        [this.tenantId, groupId],
      );
      if (authorized.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');
      await lock.query(
        `UPDATE leaf_foundation.application_form_sync_runs
         SET status='failed',error_code='SYNC_RUN_ABANDONED',finished_at=clock_timestamp()
         WHERE tenant_id=$1 AND group_id=$2 AND status='running'`,
        [this.tenantId, groupId],
      );
      runId = randomUUID();
      await lock.query(
        `INSERT INTO leaf_foundation.application_form_sync_runs
         (run_id,tenant_id,group_id,status,source_completeness)
         VALUES ($1,$2,$3,'running','not_established')`,
        [runId, this.tenantId, groupId],
      );

      let snapshot: CompanyFormSnapshot;
      try {
        snapshot = await this.client.readGroup(groupId);
      } catch (error) {
        await lock.query(
          `UPDATE leaf_foundation.application_form_sync_runs
           SET status='failed',error_code=$2,finished_at=clock_timestamp()
           WHERE run_id=$1`,
          [runId, statusCode(error)],
        );
        return 'failed';
      }
      if (snapshot.groupId !== groupId) throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      await lock.query('BEGIN');
      try {
        await this.persistSnapshot(lock, runId, snapshot);
        await lock.query(
          `UPDATE leaf_foundation.application_form_sync_runs
           SET status=$2,source_completeness=$3,form_count=$4,submission_count=$5,
               finished_at=clock_timestamp()
           WHERE run_id=$1`,
          [
            runId,
            snapshot.sourceCompleteness === 'complete' ? 'completed' : 'partial',
            snapshot.sourceCompleteness,
            snapshot.catalog.length,
            snapshot.submissions.length,
          ],
        );
        await lock.query('COMMIT');
      } catch (error) {
        await lock.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
      return snapshot.sourceCompleteness === 'complete' ? 'completed' : 'partial';
    } catch (error) {
      if (runId) {
        await lock
          .query(
            `UPDATE leaf_foundation.application_form_sync_runs
             SET status='failed',error_code=$2,finished_at=clock_timestamp()
             WHERE run_id=$1 AND status='running'`,
            [runId, statusCode(error)],
          )
          .catch(() => undefined);
      }
      return 'failed';
    } finally {
      if (acquired) {
        await lock
          .query(`SELECT pg_advisory_unlock(hashtext('leaf.application.form.sync'),hashtext($1))`, [
            lockKey,
          ])
          .catch(() => undefined);
      }
      lock.release();
    }
  }

  private async persistSnapshot(
    db: PoolClient,
    runId: string,
    snapshot: CompanyFormSnapshot,
  ): Promise<void> {
    if (
      !['complete', 'not_established'].includes(snapshot.sourceCompleteness) ||
      !Number.isFinite(Date.parse(snapshot.observedAt))
    )
      throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
    const catalogKeys = new Set<string>();
    for (const entry of snapshot.catalog) {
      const key = `${entry.threadId}\u0000${entry.formId}`;
      let schema: unknown;
      try {
        schema = JSON.parse(entry.schemaJson) as unknown;
      } catch {
        throw new FoundationError('WIKI_FORM_SCHEMA_INVALID');
      }
      if (
        entry.groupId !== snapshot.groupId ||
        !groupIdSchema.safeParse(entry.groupId).success ||
        (entry.formGroupId !== null && !groupIdSchema.safeParse(entry.formGroupId).success) ||
        !entry.threadId.trim() ||
        !entry.formId.trim() ||
        !entry.title.trim() ||
        !Number.isSafeInteger(entry.submissionCount) ||
        entry.submissionCount < 0 ||
        !isObject(schema) ||
        !Number.isFinite(Date.parse(entry.sourceReadAt)) ||
        catalogKeys.has(key)
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      catalogKeys.add(key);
      await db.query(
        `INSERT INTO leaf_foundation.application_form_catalog
         (tenant_id,group_id,thread_id,form_id,form_group_id,title,submission_count,schema_json,schema_hash,
          source_read_at,active,last_seen_run)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)
         ON CONFLICT (tenant_id,group_id,thread_id,form_id) DO UPDATE SET
          form_group_id=EXCLUDED.form_group_id,
          title=EXCLUDED.title,submission_count=EXCLUDED.submission_count,
          schema_json=EXCLUDED.schema_json,schema_hash=EXCLUDED.schema_hash,
          source_read_at=EXCLUDED.source_read_at,active=true,last_seen_run=EXCLUDED.last_seen_run`,
        [
          this.tenantId,
          entry.groupId,
          entry.threadId,
          entry.formId,
          entry.formGroupId,
          entry.title,
          entry.submissionCount,
          entry.schemaJson,
          digest(entry.schemaJson),
          isoTimestamp(entry.sourceReadAt),
          runId,
        ],
      );
    }
    const formKeys = new Set<string>();
    const submissionCounts = new Map<string, number>();
    for (const form of snapshot.forms) {
      const formKey = `${form.threadId}\u0000${form.formId}`;
      const catalogEntry = snapshot.catalog.find(
        (entry) => entry.threadId === form.threadId && entry.formId === form.formId,
      );
      let schema: unknown;
      try {
        schema = JSON.parse(form.schemaJson) as unknown;
      } catch {
        throw new FoundationError('WIKI_FORM_SCHEMA_INVALID');
      }
      if (
        form.groupId !== snapshot.groupId ||
        !groupIdSchema.safeParse(form.groupId).success ||
        (form.formGroupId !== null && !groupIdSchema.safeParse(form.formGroupId).success) ||
        !form.threadId.trim() ||
        !form.formId.trim() ||
        !form.title.trim() ||
        !formKindSchema.safeParse(form.kind).success ||
        !catalogKeys.has(formKey) ||
        !catalogEntry ||
        catalogEntry.title !== form.title ||
        catalogEntry.formGroupId !== form.formGroupId ||
        catalogEntry.submissionCount !== form.submissionCount ||
        catalogEntry.schemaJson !== form.schemaJson ||
        !Number.isSafeInteger(form.submissionCount) ||
        form.submissionCount < 0 ||
        !isObject(schema) ||
        !Number.isFinite(Date.parse(form.sourceReadAt)) ||
        formKeys.has(formKey)
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      formKeys.add(formKey);
      submissionCounts.set(formKey, 0);
      await db.query(
        `INSERT INTO leaf_foundation.application_forms
         (tenant_id,group_id,thread_id,form_id,form_group_id,title,form_kind,submission_count,
          schema_json,schema_hash,source_read_at,active,last_seen_run)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12)
         ON CONFLICT (tenant_id,group_id,thread_id,form_id) DO UPDATE SET
          form_group_id=EXCLUDED.form_group_id,
          title=EXCLUDED.title,form_kind=EXCLUDED.form_kind,
          submission_count=EXCLUDED.submission_count,schema_json=EXCLUDED.schema_json,
          schema_hash=EXCLUDED.schema_hash,source_read_at=EXCLUDED.source_read_at,
          active=true,last_seen_run=EXCLUDED.last_seen_run`,
        [
          this.tenantId,
          snapshot.groupId,
          form.threadId,
          form.formId,
          form.formGroupId,
          form.title,
          form.kind,
          form.submissionCount,
          form.schemaJson,
          digest(form.schemaJson),
          isoTimestamp(form.sourceReadAt),
          runId,
        ],
      );
    }
    const submissionKeys = new Set<string>();
    for (const submission of snapshot.submissions) {
      const formKey = `${submission.threadId}\u0000${submission.formId}`;
      const submissionKey = `${formKey}\u0000${submission.submissionId}`;
      const form = snapshot.forms.find(
        (item) => item.threadId === submission.threadId && item.formId === submission.formId,
      );
      let data: unknown;
      try {
        data = JSON.parse(submission.dataJson) as unknown;
      } catch {
        throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
      }
      if (
        submission.groupId !== snapshot.groupId ||
        !groupIdSchema.safeParse(submission.groupId).success ||
        (submission.formGroupId !== null &&
          !groupIdSchema.safeParse(submission.formGroupId).success) ||
        !form ||
        form.formGroupId !== submission.formGroupId ||
        form.kind !== submission.kind ||
        form.title !== submission.title ||
        !submission.submissionId.trim() ||
        !Number.isFinite(Date.parse(submission.submittedAt)) ||
        !Number.isFinite(Date.parse(submission.sourceReadAt)) ||
        !['submitted', 'preview'].includes(submission.recordStatus) ||
        !isObject(data) ||
        (submission.source !== null && typeof submission.source !== 'string') ||
        (submission.platform !== null && typeof submission.platform !== 'string') ||
        isPreview(submission.source, submission.platform) !==
          (submission.recordStatus === 'preview') ||
        submissionKeys.has(submissionKey)
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      submissionKeys.add(submissionKey);
      submissionCounts.set(formKey, (submissionCounts.get(formKey) ?? 0) + 1);
      const submittedAt = new Date(submission.submittedAt).toISOString();
      const sourceHash = submissionHash({
        formGroupId: submission.formGroupId,
        submittedAt,
        source: submission.source,
        platform: submission.platform,
        recordStatus: submission.recordStatus,
        data,
      });
      await db.query(
        `INSERT INTO leaf_foundation.application_form_submissions
         (tenant_id,group_id,thread_id,form_id,form_group_id,submission_id,form_title,form_kind,
          submitted_at,source,platform,record_status,data_json,source_hash,
          source_read_at,active,last_seen_run)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16)
         ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
          form_group_id=EXCLUDED.form_group_id,
          form_title=EXCLUDED.form_title,form_kind=EXCLUDED.form_kind,
          submitted_at=EXCLUDED.submitted_at,source=EXCLUDED.source,
          platform=EXCLUDED.platform,record_status=EXCLUDED.record_status,
          data_json=EXCLUDED.data_json,source_hash=EXCLUDED.source_hash,
          source_read_at=EXCLUDED.source_read_at,active=true,last_seen_run=EXCLUDED.last_seen_run`,
        [
          this.tenantId,
          snapshot.groupId,
          submission.threadId,
          submission.formId,
          submission.formGroupId,
          submission.submissionId,
          submission.title,
          submission.kind,
          submittedAt,
          submission.source,
          submission.platform,
          submission.recordStatus,
          submission.dataJson,
          sourceHash,
          isoTimestamp(submission.sourceReadAt),
          runId,
        ],
      );
    }

    if (snapshot.sourceCompleteness === 'complete') {
      if (
        snapshot.forms.some(
          (form) =>
            submissionCounts.get(`${form.threadId}\u0000${form.formId}`) !== form.submissionCount,
        )
      )
        throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');
      await db.query(
        `UPDATE leaf_foundation.application_form_catalog SET active=false
         WHERE tenant_id=$1 AND group_id=$2 AND last_seen_run<>$3`,
        [this.tenantId, snapshot.groupId, runId],
      );
      await db.query(
        `UPDATE leaf_foundation.application_forms SET active=false
         WHERE tenant_id=$1 AND group_id=$2 AND last_seen_run<>$3`,
        [this.tenantId, snapshot.groupId, runId],
      );
      await db.query(
        `UPDATE leaf_foundation.application_form_submissions SET active=false
         WHERE tenant_id=$1 AND group_id=$2 AND last_seen_run<>$3`,
        [this.tenantId, snapshot.groupId, runId],
      );
    }
  }

  async authorizeGroup(context: AuthContext, groupId: string): Promise<void> {
    validateContext(context);
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const result = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.memberships
       WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL`,
      [context.tenantId, context.riverUserId, groupId],
    );
    if (result.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');
  }

  async withAuthorizedGroupRead<T>(
    context: AuthContext,
    groupId: string,
    read: (db: PoolClient) => Promise<T>,
  ): Promise<T> {
    validateContext(context);
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const membership = await db.query(
        `SELECT 1 FROM leaf_foundation.memberships
         WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL FOR SHARE`,
        [context.tenantId, context.riverUserId, groupId],
      );
      if (membership.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');
      const result = await read(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }

  async exportForSql(
    groupId: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<{
    catalog: CompanyFormCatalogEntry[];
    forms: CompanyFormDefinition[];
    rows: CompanyFormSqlRow[];
    sourceCompleteness: 'complete' | 'not_established';
  }> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const catalogResult = await db.query<{
      group_id: string;
      form_group_id: string | null;
      thread_id: string;
      form_id: string;
      title: string;
      submission_count: number;
      schema_json: string;
      schema_hash: string;
      source_read_at: Date | string;
    }>(
      `SELECT group_id,form_group_id,thread_id,form_id,title,submission_count,schema_json,schema_hash,source_read_at
       FROM leaf_foundation.application_form_catalog
       WHERE tenant_id=$1 AND group_id=$2 AND active=true
       ORDER BY title,form_id`,
      [this.tenantId, groupId],
    );
    // Unknown source ownership cannot establish a user's per-form visibility.
    if (catalogResult.rows.some((row) => row.form_group_id === null))
      throw new FoundationError('WIKI_FORM_VISIBILITY_NOT_VERIFIED');
    const catalog: CompanyFormCatalogEntry[] = catalogResult.rows.map((row) => {
      const sourceReadAt = isoTimestamp(row.source_read_at);
      let schema: unknown;
      try {
        schema = JSON.parse(row.schema_json) as unknown;
      } catch {
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      }
      if (
        row.group_id !== groupId ||
        !isObject(schema) ||
        !Number.isSafeInteger(row.submission_count) ||
        row.submission_count < 0 ||
        digest(row.schema_json) !== row.schema_hash
      )
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      return {
        groupId: row.group_id,
        formGroupId: row.form_group_id,
        threadId: row.thread_id,
        formId: row.form_id,
        title: row.title,
        submissionCount: row.submission_count,
        schemaJson: row.schema_json,
        sourceReadAt,
      };
    });
    const formsResult = await db.query<{
      group_id: string;
      form_group_id: string | null;
      thread_id: string;
      form_id: string;
      title: string;
      form_kind: string;
      submission_count: number;
      schema_json: string;
      schema_hash: string;
      source_read_at: Date | string;
    }>(
      `SELECT group_id,form_group_id,thread_id,form_id,title,form_kind,submission_count,
         schema_json,schema_hash,source_read_at
       FROM leaf_foundation.application_forms
       WHERE tenant_id=$1 AND group_id=$2 AND active=true
       ORDER BY title,form_id`,
      [this.tenantId, groupId],
    );
    const forms: CompanyFormDefinition[] = formsResult.rows.map((row) => {
      const kind = formKindSchema.safeParse(row.form_kind);
      const sourceReadAt = isoTimestamp(row.source_read_at);
      let schema: unknown;
      try {
        schema = JSON.parse(row.schema_json) as unknown;
      } catch {
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      }
      if (
        !kind.success ||
        row.group_id !== groupId ||
        !isObject(schema) ||
        digest(row.schema_json) !== row.schema_hash
      )
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      return {
        groupId: row.group_id,
        formGroupId: row.form_group_id,
        threadId: row.thread_id,
        formId: row.form_id,
        title: row.title,
        kind: kind.data,
        submissionCount: row.submission_count,
        schemaJson: row.schema_json,
        sourceReadAt,
      };
    });
    const result = await db.query<{
      group_id: string;
      form_group_id: string | null;
      thread_id: string;
      form_id: string;
      submission_id: string;
      form_title: string;
      form_kind: string;
      submitted_at: Date | string;
      source: string | null;
      platform: string | null;
      record_status: string;
      data_json: string;
      source_hash: string;
      source_read_at: Date | string;
    }>(
      `SELECT group_id,form_group_id,thread_id,form_id,submission_id,form_title,form_kind,
         submitted_at,source,platform,record_status,data_json,source_hash,source_read_at
       FROM leaf_foundation.application_form_submissions
       WHERE tenant_id=$1 AND group_id=$2 AND active=true
       ORDER BY submitted_at DESC,form_title,submission_id`,
      [this.tenantId, groupId],
    );
    const rows: CompanyFormSqlRow[] = result.rows.map((row) => {
      const kind = formKindSchema.safeParse(row.form_kind);
      const recordStatus = z.enum(['submitted', 'preview']).safeParse(row.record_status);
      const submittedAt = isoTimestamp(row.submitted_at);
      const sourceReadAt = isoTimestamp(row.source_read_at);
      let data: unknown;
      try {
        data = JSON.parse(row.data_json) as unknown;
      } catch {
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      }
      if (
        !kind.success ||
        !recordStatus.success ||
        row.group_id !== groupId ||
        !isObject(data) ||
        !forms.some(
          (form) =>
            form.threadId === row.thread_id &&
            form.formId === row.form_id &&
            form.formGroupId === row.form_group_id &&
            form.kind === row.form_kind &&
            form.title === row.form_title,
        ) ||
        isPreview(row.source, row.platform) !== (row.record_status === 'preview') ||
        submissionHash({
          formGroupId: row.form_group_id,
          submittedAt,
          source: row.source,
          platform: row.platform,
          recordStatus: recordStatus.data,
          data,
        }) !== row.source_hash
      )
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      return {
        groupId: row.group_id,
        formGroupId: row.form_group_id,
        threadId: row.thread_id,
        formId: row.form_id,
        submissionId: row.submission_id,
        title: row.form_title,
        kind: kind.data,
        submittedAt,
        source: row.source,
        platform: row.platform,
        recordStatus: recordStatus.data,
        dataJson: row.data_json,
        sourceReadAt,
      };
    });
    const sync = await this.syncStatus(groupId, db);
    if (
      sync.sourceCompleteness === 'complete' &&
      forms.some(
        (form) =>
          rows.filter((row) => row.threadId === form.threadId && row.formId === form.formId)
            .length !== form.submissionCount,
      )
    )
      throw new FoundationError('INVALID_STORED_WIKI_FORM');
    return { catalog, forms, rows, sourceCompleteness: sync.sourceCompleteness };
  }

  async syncStatus(
    groupId: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<CompanyFormSyncStatus> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const result = await db.query<{
      status: string;
      source_completeness: string;
      form_count: number;
      submission_count: number;
      started_at: Date | null;
      finished_at: Date | null;
      last_completed_at: Date | null;
    }>(
      `SELECT status,source_completeness,form_count,submission_count,started_at,finished_at,
         (SELECT MAX(finished_at) FROM leaf_foundation.application_form_sync_runs
          WHERE tenant_id=$1 AND group_id=$2 AND status='completed') AS last_completed_at
       FROM leaf_foundation.application_form_sync_runs
       WHERE tenant_id=$1 AND group_id=$2 ORDER BY started_at DESC LIMIT 1`,
      [this.tenantId, groupId],
    );
    const row = result.rows[0];
    if (!row) {
      return {
        lastAttemptStatus: null,
        lastAttemptAt: null,
        lastCompletedAt: null,
        sourceCompleteness: 'not_established',
        formCount: 0,
        submissionCount: 0,
      };
    }
    const status = z.enum(['running', 'completed', 'partial', 'failed']).safeParse(row.status);
    const completeness = z.enum(['complete', 'not_established']).safeParse(row.source_completeness);
    if (!status.success || !completeness.success)
      throw new FoundationError('INVALID_STORED_WIKI_FORM');
    const iso = (value: Date | null): string | null => {
      if (value === null) return null;
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) throw new FoundationError('INVALID_STORED_WIKI_FORM');
      return date.toISOString();
    };
    return {
      lastAttemptStatus: status.data,
      lastAttemptAt: iso(row.started_at),
      lastCompletedAt: iso(row.last_completed_at),
      sourceCompleteness: completeness.data,
      formCount: row.form_count,
      submissionCount: row.submission_count,
    };
  }
}
