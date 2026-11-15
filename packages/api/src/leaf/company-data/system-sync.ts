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
import { LeafCompanyFormClient } from './client';

const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const retryIntervalMs = 5 * 60 * 1000;
const syncIntervalMs = 12 * 60 * 60 * 1000;
const formKindSchema = z.enum(['business_operating_hours', 'vendor_registration']);
type CompanyFormContactSourceKind =
  | 'company_profile_primary'
  | 'company_profile_alternate'
  | 'vendor_staff_registration';
type CompanyFormContactRecordStatus = 'submitted' | 'preview';
interface CompanyFormContact {
  groupId: string;
  submissionId: string;
  sourceKind: CompanyFormContactSourceKind;
  recordStatus: CompanyFormContactRecordStatus;
  companyName?: string;
  contactName?: string;
  role?: string;
  position?: string;
  phone?: string;
  email?: string;
  jobScope?: string;
  registerDate?: string;
  submittedAt: string;
  sourceReadAt: string;
}
interface CompanyFormContactsSnapshot {
  groupId: string;
  sourceCompleteness: 'complete' | 'not_established';
  sourceReadAt: string | null;
  items: CompanyFormContact[];
}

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

function isSmokeTest(source: string | null, platform: string | null): boolean {
  return [source, platform].some(
    (value) => value?.normalize('NFKC').trim().toLowerCase() === 'smoke-test',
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
      record_status text NOT NULL CHECK (record_status IN ('submitted','preview','archived','unverified')),
      archived_at timestamptz,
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
    await this.pool.query(`ALTER TABLE leaf_foundation.application_form_submissions
      ADD COLUMN IF NOT EXISTS archived_at timestamptz`);
    await this.pool.query(`ALTER TABLE leaf_foundation.application_form_submissions
      DROP CONSTRAINT IF EXISTS application_form_submissions_record_status_check`);
    await this.pool.query(`ALTER TABLE leaf_foundation.application_form_submissions
      ADD CONSTRAINT application_form_submissions_record_status_check
      CHECK (record_status IN ('submitted','preview','archived','unverified'))`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.company_profiles (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      submission_id text NOT NULL, registered_company_name text, trading_brand_name text,
      contact_person text, designation_position text, contact_number text, email_address text,
      alternative_contact text, alternative_contact_no text,
      company_type text, company_type_other_specify text, website text, ssm_registration_no text,
      business_registration_no text, tax_identification_no_tin text, sst_registered text,
      sst_registration_no text, registered_address text, business_office_address text,
      business_address text, record_status text NOT NULL CHECK (record_status IN ('submitted','preview','archived','unverified')),
      submitted_at timestamptz NOT NULL, source_read_at timestamptz NOT NULL, source_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id,submission_id),
      FOREIGN KEY (tenant_id,group_id,thread_id,form_id,submission_id)
        REFERENCES leaf_foundation.application_form_submissions (tenant_id,group_id,thread_id,form_id,submission_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.company_profiles
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS company_profiles_group_lookup
      ON leaf_foundation.company_profiles (tenant_id,group_id,record_status,active)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.vendor_company_registrations (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      submission_id text NOT NULL, company_name text, company_type text, company_type_other_specify text,
      business_registration_no text, record_status text NOT NULL CHECK (record_status IN ('submitted','preview','archived','unverified')),
      submitted_at timestamptz NOT NULL, source_read_at timestamptz NOT NULL, source_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id,submission_id),
      FOREIGN KEY (tenant_id,group_id,thread_id,form_id,submission_id)
        REFERENCES leaf_foundation.application_form_submissions (tenant_id,group_id,thread_id,form_id,submission_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.vendor_company_registrations
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS vendor_company_registrations_group_lookup
      ON leaf_foundation.vendor_company_registrations (tenant_id,group_id,record_status,active)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.vendor_staff_contacts (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      submission_id text NOT NULL, company_name text, contact_name text, role text, position text,
      phone text, email text, job_scope text, register_date text, record_status text NOT NULL
        CHECK (record_status IN ('submitted','preview','archived','unverified')),
      submitted_at timestamptz NOT NULL, source_read_at timestamptz NOT NULL, source_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id,submission_id),
      FOREIGN KEY (tenant_id,group_id,thread_id,form_id,submission_id)
        REFERENCES leaf_foundation.application_form_submissions (tenant_id,group_id,thread_id,form_id,submission_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.vendor_staff_contacts
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS vendor_staff_contacts_group_lookup
      ON leaf_foundation.vendor_staff_contacts (tenant_id,group_id,record_status,active)`);
    await this.pool
      .query(`CREATE TABLE IF NOT EXISTS leaf_foundation.company_operating_hour_records (
      tenant_id text NOT NULL, group_id text NOT NULL, thread_id text NOT NULL, form_id text NOT NULL,
      form_group_id text,
      submission_id text NOT NULL, day_of_week text NOT NULL CHECK (day_of_week IN
        ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday')),
      opening_time text, closing_time text, operating_status text,
      record_status text NOT NULL CHECK (record_status IN ('submitted','preview','archived','unverified')),
      submitted_at timestamptz NOT NULL, source_read_at timestamptz NOT NULL, source_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid NOT NULL,
      PRIMARY KEY (tenant_id,group_id,thread_id,form_id,submission_id,day_of_week),
      FOREIGN KEY (tenant_id,group_id,thread_id,form_id,submission_id)
        REFERENCES leaf_foundation.application_form_submissions (tenant_id,group_id,thread_id,form_id,submission_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.company_operating_hour_records
      ADD COLUMN IF NOT EXISTS form_group_id text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS company_operating_hour_records_group_lookup
      ON leaf_foundation.company_operating_hour_records (tenant_id,group_id,record_status,active,day_of_week)`);
    await this.pool.query(`CREATE OR REPLACE VIEW leaf_foundation.company_profile_details AS
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,form_title,submitted_at,
        source_read_at,
        NULLIF(data_json::jsonb->>'registered_company_name','') AS registered_company_name,
        NULLIF(data_json::jsonb->>'trading_brand_name','') AS trading_brand_name,
        NULLIF(data_json::jsonb->>'company_type','') AS company_type,
        NULLIF(data_json::jsonb->>'company_type_other_specify','') AS company_type_other_specify,
        NULLIF(data_json::jsonb->>'website_if_applicable','') AS website,
        NULLIF(data_json::jsonb->>'ssm_registration_no','') AS ssm_registration_no,
        NULLIF(data_json::jsonb->>'business_registration_no','') AS business_registration_no,
        NULLIF(data_json::jsonb->>'tax_identification_no_tin','') AS tax_identification_no_tin,
        NULLIF(data_json::jsonb->>'sst_registered','') AS sst_registered,
        NULLIF(data_json::jsonb->>'sst_registration_no','') AS sst_registration_no,
        NULLIF(data_json::jsonb->>'registered_address','') AS registered_address,
        NULLIF(data_json::jsonb->>'business_office_address_if_different','') AS business_office_address,
        NULLIF(data_json::jsonb->>'business_address','') AS business_address,
        record_status,
        NULLIF(data_json::jsonb->>'project_1_site_name','') AS project_site_name,
        NULLIF(data_json::jsonb->>'project_1_site_id','') AS project_site_id,
        NULLIF(data_json::jsonb->>'project_1_address','') AS project_address,
        NULLIF(data_json::jsonb->>'project_1_site_contact_number','') AS project_site_contact_number,
        NULLIF(data_json::jsonb->>'project_1_project_email','') AS project_email,
        NULLIF(data_json::jsonb->>'project_1_management_office_contact','') AS project_management_office_contact,
        NULLIF(data_json::jsonb->>'project_1_emergency_contact','') AS project_emergency_contact,
        NULLIF(data_json::jsonb->>'lunch_break_start','') AS lunch_break_start,
        NULLIF(data_json::jsonb->>'lunch_break_end','') AS lunch_break_end,
        NULLIF(data_json::jsonb->>'public_holiday_arrangement','') AS public_holiday_arrangement,
        NULLIF(data_json::jsonb->>'special_operating_notes','') AS special_operating_notes,
        NULLIF(data_json::jsonb->>'remarks_special_instructions','') AS remarks_special_instructions
      FROM leaf_foundation.application_form_submissions
      WHERE form_kind='business_operating_hours' AND form_group_id IS NOT NULL
        AND record_status IN ('submitted','preview') AND active=true`);
    await this.pool.query(`CREATE OR REPLACE VIEW leaf_foundation.application_form_contacts AS
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,submitted_at,source_read_at,
        'company_profile_primary'::text AS source_kind,
        registered_company_name AS company_name,
        contact_person AS contact_name,
        designation_position AS role,
        contact_number AS phone,
        email_address AS email,
        NULL::text AS job_scope, NULL::text AS register_date, record_status,
        NULL::text AS position, NULL::text AS special_pass
      FROM leaf_foundation.company_profiles
      WHERE form_group_id IS NOT NULL AND record_status IN ('submitted','preview') AND active=true
      UNION ALL
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,submitted_at,source_read_at,
        'company_profile_alternate'::text,
        registered_company_name,
        alternative_contact,
        NULL::text,
        alternative_contact_no,
        NULL::text, NULL::text, NULL::text, record_status, NULL::text, NULL::text
      FROM leaf_foundation.company_profiles
      WHERE form_group_id IS NOT NULL AND record_status IN ('submitted','preview') AND active=true
      UNION ALL
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,submitted_at,source_read_at,
        'vendor_staff_registration'::text,
        company_name,contact_name,role,phone,email,job_scope,register_date,record_status,
        position,NULL::text AS special_pass
      FROM leaf_foundation.vendor_staff_contacts
      WHERE form_group_id IS NOT NULL AND record_status IN ('submitted','preview') AND active=true`);
    await this.pool.query(`CREATE OR REPLACE VIEW leaf_foundation.company_operating_hours AS
      SELECT s.tenant_id,s.group_id,s.thread_id,s.form_id,s.submission_id,s.submitted_at,
        s.source_read_at,h.day_of_week,h.opening_time,h.closing_time,h.operating_status,s.record_status
      FROM leaf_foundation.application_form_submissions s
      CROSS JOIN LATERAL (VALUES
        ('Monday',NULLIF(s.data_json::jsonb->>'monday_opening_time',''),NULLIF(s.data_json::jsonb->>'monday_closing_time',''),NULLIF(s.data_json::jsonb->>'monday_operating_status','')),
        ('Tuesday',NULLIF(s.data_json::jsonb->>'tuesday_opening_time',''),NULLIF(s.data_json::jsonb->>'tuesday_closing_time',''),NULLIF(s.data_json::jsonb->>'tuesday_operating_status','')),
        ('Wednesday',NULLIF(s.data_json::jsonb->>'wednesday_opening_time',''),NULLIF(s.data_json::jsonb->>'wednesday_closing_time',''),NULLIF(s.data_json::jsonb->>'wednesday_operating_status','')),
        ('Thursday',NULLIF(s.data_json::jsonb->>'thursday_opening_time',''),NULLIF(s.data_json::jsonb->>'thursday_closing_time',''),NULLIF(s.data_json::jsonb->>'thursday_operating_status','')),
        ('Friday',NULLIF(s.data_json::jsonb->>'friday_opening_time',''),NULLIF(s.data_json::jsonb->>'friday_closing_time',''),NULLIF(s.data_json::jsonb->>'friday_operating_status','')),
        ('Saturday',NULLIF(s.data_json::jsonb->>'saturday_opening_time',''),NULLIF(s.data_json::jsonb->>'saturday_closing_time',''),NULLIF(s.data_json::jsonb->>'saturday_operating_status','')),
        ('Sunday',NULLIF(s.data_json::jsonb->>'sunday_opening_time',''),NULLIF(s.data_json::jsonb->>'sunday_closing_time',''),NULLIF(s.data_json::jsonb->>'sunday_operating_status',''))
      ) AS h(day_of_week,opening_time,closing_time,operating_status)
      WHERE s.form_kind='business_operating_hours' AND s.form_group_id IS NOT NULL
        AND s.record_status IN ('submitted','preview') AND s.active=true`);
    await this.backfillNormalizedRecords();
  }

  private async backfillNormalizedRecords(): Promise<void> {
    await this.pool.query(
      `INSERT INTO leaf_foundation.company_profiles
      (tenant_id,group_id,thread_id,form_id,submission_id,registered_company_name,
       trading_brand_name,contact_person,designation_position,contact_number,email_address,
       alternative_contact,alternative_contact_no,company_type,company_type_other_specify,website,ssm_registration_no,
       business_registration_no,tax_identification_no_tin,sst_registered,sst_registration_no,
       registered_address,business_office_address,business_address,record_status,submitted_at,
       source_read_at,source_hash,active,last_seen_run)
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,
       NULLIF(data_json::jsonb->>'registered_company_name',''),
       NULLIF(data_json::jsonb->>'trading_brand_name',''),
       NULLIF(data_json::jsonb->>'contact_person',''),
       NULLIF(data_json::jsonb->>'designation_position',''),
       NULLIF(data_json::jsonb->>'contact_number',''),
       NULLIF(data_json::jsonb->>'email_address',''),
       NULLIF(data_json::jsonb->>'alternative_contact',''),
       NULLIF(data_json::jsonb->>'alternative_contact_no',''),
       NULLIF(data_json::jsonb->>'company_type',''),
       NULLIF(data_json::jsonb->>'company_type_other_specify',''),
       NULLIF(data_json::jsonb->>'website_if_applicable',''),
       NULLIF(data_json::jsonb->>'ssm_registration_no',''),
       NULLIF(data_json::jsonb->>'business_registration_no',''),
       NULLIF(data_json::jsonb->>'tax_identification_no_tin',''),
       NULLIF(data_json::jsonb->>'sst_registered',''),
       NULLIF(data_json::jsonb->>'sst_registration_no',''),
       NULLIF(data_json::jsonb->>'registered_address',''),
       NULLIF(data_json::jsonb->>'business_office_address_if_different',''),
       NULLIF(data_json::jsonb->>'business_address',''),
       record_status,submitted_at,source_read_at,source_hash,active,last_seen_run
      FROM leaf_foundation.application_form_submissions
      WHERE tenant_id=$1 AND form_kind='business_operating_hours'
      ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
       registered_company_name=EXCLUDED.registered_company_name,
       trading_brand_name=EXCLUDED.trading_brand_name,company_type=EXCLUDED.company_type,
       contact_person=EXCLUDED.contact_person,designation_position=EXCLUDED.designation_position,
       contact_number=EXCLUDED.contact_number,email_address=EXCLUDED.email_address,
       alternative_contact=EXCLUDED.alternative_contact,
       alternative_contact_no=EXCLUDED.alternative_contact_no,
       company_type_other_specify=EXCLUDED.company_type_other_specify,website=EXCLUDED.website,
       ssm_registration_no=EXCLUDED.ssm_registration_no,
       business_registration_no=EXCLUDED.business_registration_no,
       tax_identification_no_tin=EXCLUDED.tax_identification_no_tin,
       sst_registered=EXCLUDED.sst_registered,sst_registration_no=EXCLUDED.sst_registration_no,
       registered_address=EXCLUDED.registered_address,
       business_office_address=EXCLUDED.business_office_address,
       business_address=EXCLUDED.business_address,record_status=EXCLUDED.record_status,
       submitted_at=EXCLUDED.submitted_at,source_read_at=EXCLUDED.source_read_at,
       source_hash=EXCLUDED.source_hash,active=EXCLUDED.active,last_seen_run=EXCLUDED.last_seen_run`,
      [this.tenantId],
    );
    await this.pool.query(
      `INSERT INTO leaf_foundation.vendor_company_registrations
      (tenant_id,group_id,thread_id,form_id,submission_id,company_name,company_type,
       company_type_other_specify,business_registration_no,record_status,submitted_at,
       source_read_at,source_hash,active,last_seen_run)
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,
       NULLIF(data_json::jsonb->>'company_name',''),NULLIF(data_json::jsonb->>'company_type',''),
       NULLIF(data_json::jsonb->>'company_type_other_specify',''),
       NULLIF(data_json::jsonb->>'business_registration_no',''),record_status,submitted_at,
       source_read_at,source_hash,active,last_seen_run
      FROM leaf_foundation.application_form_submissions
      WHERE tenant_id=$1 AND form_kind='vendor_registration'
      ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
       company_name=EXCLUDED.company_name,company_type=EXCLUDED.company_type,
       company_type_other_specify=EXCLUDED.company_type_other_specify,
       business_registration_no=EXCLUDED.business_registration_no,
       record_status=EXCLUDED.record_status,submitted_at=EXCLUDED.submitted_at,
       source_read_at=EXCLUDED.source_read_at,source_hash=EXCLUDED.source_hash,
       active=EXCLUDED.active,last_seen_run=EXCLUDED.last_seen_run`,
      [this.tenantId],
    );
    await this.pool.query(
      `INSERT INTO leaf_foundation.vendor_staff_contacts
      (tenant_id,group_id,thread_id,form_id,submission_id,company_name,contact_name,role,
       position,phone,email,job_scope,register_date,record_status,submitted_at,source_read_at,
       source_hash,active,last_seen_run)
      SELECT tenant_id,group_id,thread_id,form_id,submission_id,
       NULLIF(data_json::jsonb->>'company_name',''),NULLIF(data_json::jsonb->>'staff_name',''),
       NULLIF(data_json::jsonb->>'staff_role',''),NULLIF(data_json::jsonb->>'position',''),
       NULLIF(data_json::jsonb->>'tel_no',''),NULLIF(data_json::jsonb->>'email_address',''),
       NULLIF(data_json::jsonb->>'job_scope',''),NULLIF(data_json::jsonb->>'register_date',''),
       record_status,submitted_at,source_read_at,source_hash,active,last_seen_run
      FROM leaf_foundation.application_form_submissions
      WHERE tenant_id=$1 AND form_kind='vendor_registration'
      ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
       company_name=EXCLUDED.company_name,contact_name=EXCLUDED.contact_name,role=EXCLUDED.role,
       position=EXCLUDED.position,phone=EXCLUDED.phone,email=EXCLUDED.email,
       job_scope=EXCLUDED.job_scope,register_date=EXCLUDED.register_date,
       record_status=EXCLUDED.record_status,submitted_at=EXCLUDED.submitted_at,
       source_read_at=EXCLUDED.source_read_at,source_hash=EXCLUDED.source_hash,
       active=EXCLUDED.active,last_seen_run=EXCLUDED.last_seen_run`,
      [this.tenantId],
    );
    await this.pool.query(
      `INSERT INTO leaf_foundation.company_operating_hour_records
      (tenant_id,group_id,thread_id,form_id,submission_id,day_of_week,opening_time,
       closing_time,operating_status,record_status,submitted_at,source_read_at,source_hash,
       active,last_seen_run)
      SELECT s.tenant_id,s.group_id,s.thread_id,s.form_id,s.submission_id,h.day_of_week,
       h.opening_time,h.closing_time,h.operating_status,s.record_status,s.submitted_at,
       s.source_read_at,s.source_hash,s.active,s.last_seen_run
      FROM leaf_foundation.application_form_submissions s
      CROSS JOIN LATERAL (VALUES
       ('Monday',NULLIF(s.data_json::jsonb->>'monday_opening_time',''),NULLIF(s.data_json::jsonb->>'monday_closing_time',''),NULLIF(s.data_json::jsonb->>'monday_operating_status','')),
       ('Tuesday',NULLIF(s.data_json::jsonb->>'tuesday_opening_time',''),NULLIF(s.data_json::jsonb->>'tuesday_closing_time',''),NULLIF(s.data_json::jsonb->>'tuesday_operating_status','')),
       ('Wednesday',NULLIF(s.data_json::jsonb->>'wednesday_opening_time',''),NULLIF(s.data_json::jsonb->>'wednesday_closing_time',''),NULLIF(s.data_json::jsonb->>'wednesday_operating_status','')),
       ('Thursday',NULLIF(s.data_json::jsonb->>'thursday_opening_time',''),NULLIF(s.data_json::jsonb->>'thursday_closing_time',''),NULLIF(s.data_json::jsonb->>'thursday_operating_status','')),
       ('Friday',NULLIF(s.data_json::jsonb->>'friday_opening_time',''),NULLIF(s.data_json::jsonb->>'friday_closing_time',''),NULLIF(s.data_json::jsonb->>'friday_operating_status','')),
       ('Saturday',NULLIF(s.data_json::jsonb->>'saturday_opening_time',''),NULLIF(s.data_json::jsonb->>'saturday_closing_time',''),NULLIF(s.data_json::jsonb->>'saturday_operating_status','')),
       ('Sunday',NULLIF(s.data_json::jsonb->>'sunday_opening_time',''),NULLIF(s.data_json::jsonb->>'sunday_closing_time',''),NULLIF(s.data_json::jsonb->>'sunday_operating_status',''))
      ) AS h(day_of_week,opening_time,closing_time,operating_status)
      WHERE s.tenant_id=$1 AND s.form_kind='business_operating_hours'
      ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id,day_of_week) DO UPDATE SET
       opening_time=EXCLUDED.opening_time,closing_time=EXCLUDED.closing_time,
       operating_status=EXCLUDED.operating_status,record_status=EXCLUDED.record_status,
       submitted_at=EXCLUDED.submitted_at,source_read_at=EXCLUDED.source_read_at,
       source_hash=EXCLUDED.source_hash,active=EXCLUDED.active,last_seen_run=EXCLUDED.last_seen_run`,
      [this.tenantId],
    );
    for (const table of [
      'company_profiles',
      'vendor_company_registrations',
      'vendor_staff_contacts',
      'company_operating_hour_records',
    ]) {
      await this.pool.query(
        `UPDATE leaf_foundation.${table} AS normalized
         SET form_group_id=source.form_group_id
         FROM leaf_foundation.application_form_submissions AS source
         WHERE normalized.tenant_id=source.tenant_id
           AND normalized.group_id=source.group_id
           AND normalized.thread_id=source.thread_id
           AND normalized.form_id=source.form_id
           AND normalized.submission_id=source.submission_id
           AND normalized.tenant_id=$1
           AND normalized.form_group_id IS DISTINCT FROM source.form_group_id`,
        [this.tenantId],
      );
    }
  }

  async dueGroups(groupIds?: readonly string[]): Promise<string[]> {
    if (groupIds?.some((groupId) => !groupIdSchema.safeParse(groupId).success)) {
      throw new FoundationError('INVALID_WIKI_GROUP');
    }
    const result = await this.pool.query<{ group_id: string }>(
      `SELECT group_id FROM (
         SELECT m.group_id,
           (SELECT MAX(r.started_at) FROM leaf_foundation.application_form_sync_runs r
            WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id) AS latest_started_at
         FROM leaf_foundation.memberships m
         WHERE m.tenant_id=$1 AND m.revoked_at IS NULL
           AND m.group_id ~ '^[1-9][0-9]*$'
           AND ($4::text[] IS NULL OR m.group_id=ANY($4::text[]))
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
      [this.tenantId, retryIntervalMs, syncIntervalMs, groupIds ?? null],
    );
    return result.rows.map((row) => row.group_id);
  }

  async syncDueGroups(groupIds?: readonly string[]): Promise<void> {
    let failed = false;
    for (const groupId of await this.dueGroups(groupIds)) {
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
    const restrictedKeys = new Set<string>();
    for (const form of snapshot.roleRestrictedForms) {
      const key = `${form.threadId}\u0000${form.formId}`;
      if (
        !form.threadId.trim() ||
        !form.formId.trim() ||
        restrictedKeys.has(key) ||
        snapshot.catalog.some(
          (entry) => entry.threadId === form.threadId && entry.formId === form.formId,
        ) ||
        snapshot.forms.some(
          (entry) => entry.threadId === form.threadId && entry.formId === form.formId,
        ) ||
        snapshot.submissions.some(
          (entry) => entry.threadId === form.threadId && entry.formId === form.formId,
        )
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      restrictedKeys.add(key);
    }
    if (restrictedKeys.size > 0 && snapshot.sourceCompleteness !== 'not_established')
      throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');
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
         (tenant_id,group_id,form_group_id,thread_id,form_id,title,submission_count,schema_json,schema_hash,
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
          entry.formGroupId,
          entry.threadId,
          entry.formId,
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
        catalogEntry.formGroupId !== form.formGroupId ||
        catalogEntry.title !== form.title ||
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
         (tenant_id,group_id,form_group_id,thread_id,form_id,title,form_kind,submission_count,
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
          form.formGroupId,
          form.threadId,
          form.formId,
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
        !['submitted', 'preview', 'archived', 'unverified'].includes(submission.recordStatus) ||
        !isObject(data) ||
        (submission.source !== null && typeof submission.source !== 'string') ||
        (submission.platform !== null && typeof submission.platform !== 'string') ||
        (submission.recordStatus === 'preview' &&
          !isPreview(submission.source, submission.platform)) ||
        (submission.recordStatus !== 'preview' &&
          isPreview(submission.source, submission.platform)) ||
        (isSmokeTest(submission.source, submission.platform) &&
          !['unverified', 'archived'].includes(submission.recordStatus)) ||
        (submission.recordStatus !== 'archived' &&
          submission.recordStatus !== 'unverified' &&
          submission.archivedAt !== null) ||
        (submission.archivedAt !== null && !Number.isFinite(Date.parse(submission.archivedAt))) ||
        submissionKeys.has(submissionKey)
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      submissionKeys.add(submissionKey);
      submissionCounts.set(formKey, (submissionCounts.get(formKey) ?? 0) + 1);
      const submittedAt = new Date(submission.submittedAt).toISOString();
      const payload = JSON.stringify({
        submittedAt,
        source: submission.source,
        platform: submission.platform,
        recordStatus: submission.recordStatus,
        archivedAt: submission.archivedAt,
        data,
      });
      await db.query(
        `INSERT INTO leaf_foundation.application_form_submissions
         (tenant_id,group_id,form_group_id,thread_id,form_id,submission_id,form_title,form_kind,
          submitted_at,source,platform,record_status,archived_at,data_json,source_hash,
          source_read_at,active,last_seen_run)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,$17)
         ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
          form_group_id=EXCLUDED.form_group_id,
          form_title=EXCLUDED.form_title,form_kind=EXCLUDED.form_kind,
          submitted_at=EXCLUDED.submitted_at,source=EXCLUDED.source,
          platform=EXCLUDED.platform,record_status=EXCLUDED.record_status,
          archived_at=EXCLUDED.archived_at,
          data_json=EXCLUDED.data_json,source_hash=EXCLUDED.source_hash,
          source_read_at=EXCLUDED.source_read_at,active=true,last_seen_run=EXCLUDED.last_seen_run`,
        [
          this.tenantId,
          snapshot.groupId,
          submission.formGroupId,
          submission.threadId,
          submission.formId,
          submission.submissionId,
          submission.title,
          submission.kind,
          submittedAt,
          submission.source,
          submission.platform,
          submission.recordStatus,
          submission.archivedAt,
          submission.dataJson,
          digest(payload),
          isoTimestamp(submission.sourceReadAt),
          runId,
        ],
      );
      await this.persistNormalizedSubmission(
        db,
        runId,
        submission,
        digest(payload),
        submittedAt,
        data,
      );
    }

    for (const form of snapshot.roleRestrictedForms) {
      const scope = [this.tenantId, snapshot.groupId, form.threadId, form.formId];
      for (const table of [
        'company_operating_hour_records',
        'vendor_staff_contacts',
        'vendor_company_registrations',
        'company_profiles',
        'application_form_submissions',
        'application_forms',
        'application_form_catalog',
      ]) {
        await db.query(
          `UPDATE leaf_foundation.${table} SET active=false
           WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND active=true`,
          scope,
        );
      }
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
      for (const table of [
        'company_profiles',
        'vendor_company_registrations',
        'vendor_staff_contacts',
        'company_operating_hour_records',
      ]) {
        await db.query(
          `UPDATE leaf_foundation.${table} SET active=false
           WHERE tenant_id=$1 AND group_id=$2 AND last_seen_run<>$3`,
          [this.tenantId, snapshot.groupId, runId],
        );
      }
    }
  }

  private async persistNormalizedSubmission(
    db: PoolClient,
    runId: string,
    submission: CompanyFormSnapshot['submissions'][number],
    sourceHash: string,
    submittedAt: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const value = (key: string): string | null => {
      const raw = data[key];
      if (raw == null) return null;
      if (typeof raw !== 'string') throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
      return raw.trim() || null;
    };
    const key = [
      this.tenantId,
      submission.groupId,
      submission.threadId,
      submission.formId,
      submission.submissionId,
    ];
    const common = [
      ...key,
      submission.recordStatus,
      submittedAt,
      isoTimestamp(submission.sourceReadAt),
      sourceHash,
      runId,
    ];
    if (submission.kind === 'business_operating_hours') {
      await db.query(
        `INSERT INTO leaf_foundation.company_profiles
         (tenant_id,group_id,thread_id,form_id,submission_id,registered_company_name,
          trading_brand_name,contact_person,designation_position,contact_number,email_address,
          alternative_contact,alternative_contact_no,company_type,company_type_other_specify,website,ssm_registration_no,
          business_registration_no,tax_identification_no_tin,sst_registered,sst_registration_no,
          registered_address,business_office_address,business_address,record_status,submitted_at,
          source_read_at,source_hash,active,last_seen_run)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,true,$29)
         ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
          registered_company_name=EXCLUDED.registered_company_name,
          trading_brand_name=EXCLUDED.trading_brand_name,company_type=EXCLUDED.company_type,
          contact_person=EXCLUDED.contact_person,designation_position=EXCLUDED.designation_position,
          contact_number=EXCLUDED.contact_number,email_address=EXCLUDED.email_address,
          alternative_contact=EXCLUDED.alternative_contact,
          alternative_contact_no=EXCLUDED.alternative_contact_no,
          company_type_other_specify=EXCLUDED.company_type_other_specify,website=EXCLUDED.website,
          ssm_registration_no=EXCLUDED.ssm_registration_no,
          business_registration_no=EXCLUDED.business_registration_no,
          tax_identification_no_tin=EXCLUDED.tax_identification_no_tin,
          sst_registered=EXCLUDED.sst_registered,sst_registration_no=EXCLUDED.sst_registration_no,
          registered_address=EXCLUDED.registered_address,
          business_office_address=EXCLUDED.business_office_address,
          business_address=EXCLUDED.business_address,record_status=EXCLUDED.record_status,
          submitted_at=EXCLUDED.submitted_at,source_read_at=EXCLUDED.source_read_at,
          source_hash=EXCLUDED.source_hash,active=true,last_seen_run=EXCLUDED.last_seen_run`,
        [
          ...key,
          value('registered_company_name'),
          value('trading_brand_name'),
          value('contact_person'),
          value('designation_position'),
          value('contact_number'),
          value('email_address'),
          value('alternative_contact'),
          value('alternative_contact_no'),
          value('company_type'),
          value('company_type_other_specify'),
          value('website_if_applicable'),
          value('ssm_registration_no'),
          value('business_registration_no'),
          value('tax_identification_no_tin'),
          value('sst_registered'),
          value('sst_registration_no'),
          value('registered_address'),
          value('business_office_address_if_different'),
          value('business_address'),
          ...common.slice(5),
        ],
      );
      const days = [
        ['Monday', 'monday'],
        ['Tuesday', 'tuesday'],
        ['Wednesday', 'wednesday'],
        ['Thursday', 'thursday'],
        ['Friday', 'friday'],
        ['Saturday', 'saturday'],
        ['Sunday', 'sunday'],
      ] as const;
      for (const [day, sourceKey] of days) {
        await db.query(
          `INSERT INTO leaf_foundation.company_operating_hour_records
           (tenant_id,group_id,thread_id,form_id,submission_id,day_of_week,opening_time,
            closing_time,operating_status,record_status,submitted_at,source_read_at,source_hash,
            active,last_seen_run)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14)
           ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id,day_of_week) DO UPDATE SET
            opening_time=EXCLUDED.opening_time,closing_time=EXCLUDED.closing_time,
            operating_status=EXCLUDED.operating_status,record_status=EXCLUDED.record_status,
            submitted_at=EXCLUDED.submitted_at,source_read_at=EXCLUDED.source_read_at,
            source_hash=EXCLUDED.source_hash,active=true,last_seen_run=EXCLUDED.last_seen_run`,
          [
            ...key,
            day,
            value(`${sourceKey}_opening_time`),
            value(`${sourceKey}_closing_time`),
            value(`${sourceKey}_operating_status`),
            ...common.slice(5),
          ],
        );
      }
      await db.query(
        `UPDATE leaf_foundation.company_profiles SET form_group_id=$6
         WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND submission_id=$5`,
        [...key, submission.formGroupId],
      );
      await db.query(
        `UPDATE leaf_foundation.company_operating_hour_records SET form_group_id=$6
         WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND submission_id=$5`,
        [...key, submission.formGroupId],
      );
      return;
    }
    await db.query(
      `INSERT INTO leaf_foundation.vendor_company_registrations
       (tenant_id,group_id,thread_id,form_id,submission_id,company_name,company_type,
        company_type_other_specify,business_registration_no,record_status,submitted_at,
        source_read_at,source_hash,active,last_seen_run)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14)
       ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
        company_name=EXCLUDED.company_name,company_type=EXCLUDED.company_type,
        company_type_other_specify=EXCLUDED.company_type_other_specify,
        business_registration_no=EXCLUDED.business_registration_no,
        record_status=EXCLUDED.record_status,submitted_at=EXCLUDED.submitted_at,
        source_read_at=EXCLUDED.source_read_at,source_hash=EXCLUDED.source_hash,
        active=true,last_seen_run=EXCLUDED.last_seen_run`,
      [
        ...key,
        value('company_name'),
        value('company_type'),
        value('company_type_other_specify'),
        value('business_registration_no'),
        ...common.slice(5),
      ],
    );
    await db.query(
      `INSERT INTO leaf_foundation.vendor_staff_contacts
       (tenant_id,group_id,thread_id,form_id,submission_id,company_name,contact_name,role,
        position,phone,email,job_scope,register_date,record_status,submitted_at,source_read_at,
        source_hash,active,last_seen_run)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,true,$18)
       ON CONFLICT (tenant_id,group_id,thread_id,form_id,submission_id) DO UPDATE SET
        company_name=EXCLUDED.company_name,contact_name=EXCLUDED.contact_name,
        role=EXCLUDED.role,position=EXCLUDED.position,phone=EXCLUDED.phone,email=EXCLUDED.email,
        job_scope=EXCLUDED.job_scope,register_date=EXCLUDED.register_date,
        record_status=EXCLUDED.record_status,submitted_at=EXCLUDED.submitted_at,
        source_read_at=EXCLUDED.source_read_at,source_hash=EXCLUDED.source_hash,
        active=true,last_seen_run=EXCLUDED.last_seen_run`,
      [
        ...key,
        value('company_name'),
        value('staff_name'),
        value('staff_role'),
        value('position'),
        value('tel_no'),
        value('email_address'),
        value('job_scope'),
        value('register_date'),
        ...common.slice(5),
      ],
    );
    await db.query(
      `UPDATE leaf_foundation.vendor_company_registrations SET form_group_id=$6
       WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND submission_id=$5`,
      [...key, submission.formGroupId],
    );
    await db.query(
      `UPDATE leaf_foundation.vendor_staff_contacts SET form_group_id=$6
       WHERE tenant_id=$1 AND group_id=$2 AND thread_id=$3 AND form_id=$4 AND submission_id=$5`,
      [...key, submission.formGroupId],
    );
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

  async exportContacts(groupId: string, db: PoolClient): Promise<CompanyFormContactsSnapshot> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const result = await db.query<{
      group_id: string;
      submission_id: string;
      source_kind: CompanyFormContactSourceKind;
      record_status: CompanyFormContactRecordStatus;
      company_name: string | null;
      contact_name: string | null;
      role: string | null;
      position: string | null;
      phone: string | null;
      email: string | null;
      job_scope: string | null;
      register_date: string | null;
      submitted_at: Date | string;
      source_read_at: Date | string;
    }>(
      `SELECT group_id,submission_id,source_kind,record_status,company_name,contact_name,role,position,phone,email,
         job_scope,register_date,submitted_at,source_read_at
       FROM leaf_foundation.application_form_contacts
       WHERE tenant_id=$1 AND group_id=$2
       ORDER BY submitted_at DESC,submission_id,source_kind
       LIMIT 501`,
      [this.tenantId, groupId],
    );
    if (result.rows.length > 500) throw new FoundationError('COMPANY_FORM_CONTACTS_TOO_MANY');
    const items: CompanyFormContact[] = result.rows.map((row) => {
      const submittedAt = isoTimestamp(row.submitted_at);
      const sourceReadAt = isoTimestamp(row.source_read_at);
      if (
        row.group_id !== groupId ||
        !row.submission_id.trim() ||
        !['submitted', 'preview'].includes(row.record_status)
      )
        throw new FoundationError('INVALID_STORED_WIKI_FORM');
      return {
        groupId,
        submissionId: row.submission_id,
        sourceKind: row.source_kind,
        recordStatus: row.record_status,
        ...(row.company_name ? { companyName: row.company_name } : {}),
        ...(row.contact_name ? { contactName: row.contact_name } : {}),
        ...(row.role ? { role: row.role } : {}),
        ...(row.position ? { position: row.position } : {}),
        ...(row.phone ? { phone: row.phone } : {}),
        ...(row.email ? { email: row.email } : {}),
        ...(row.job_scope ? { jobScope: row.job_scope } : {}),
        ...(row.register_date ? { registerDate: row.register_date } : {}),
        submittedAt,
        sourceReadAt,
      };
    });
    const status = await this.syncStatus(groupId, db);
    return {
      groupId,
      sourceCompleteness: status.sourceCompleteness,
      sourceReadAt: status.lastCompletedAt,
      items,
    };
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
    const sync = await this.syncStatus(groupId, db);
    if (
      sync.lastAttemptStatus === null ||
      sync.lastAttemptStatus === 'running' ||
      sync.lastAttemptStatus === 'failed'
    )
      throw new FoundationError('WIKI_FORM_READ_NOT_VERIFIED');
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
    if (formsResult.rows.some((row) => row.form_group_id === null))
      throw new FoundationError('WIKI_FORM_VISIBILITY_NOT_VERIFIED');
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
      archived_at: Date | string | null;
      data_json: string;
      source_hash: string;
      source_read_at: Date | string;
    }>(
      `SELECT group_id,form_group_id,thread_id,form_id,submission_id,form_title,form_kind,
         submitted_at,source,platform,record_status,archived_at,data_json,source_hash,source_read_at
       FROM leaf_foundation.application_form_submissions
       WHERE tenant_id=$1 AND group_id=$2 AND active=true
       ORDER BY submitted_at DESC,form_title,submission_id`,
      [this.tenantId, groupId],
    );
    const rows: CompanyFormSqlRow[] = result.rows.map((row) => {
      const kind = formKindSchema.safeParse(row.form_kind);
      const recordStatus = z
        .enum(['submitted', 'preview', 'archived', 'unverified'])
        .safeParse(row.record_status);
      const submittedAt = isoTimestamp(row.submitted_at);
      const sourceReadAt = isoTimestamp(row.source_read_at);
      const archivedAt = row.archived_at === null ? null : isoTimestamp(row.archived_at);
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
        (row.archived_at !== null && !archivedAt) ||
        !isObject(data) ||
        !forms.some(
          (form) =>
            form.threadId === row.thread_id &&
            form.formId === row.form_id &&
            form.formGroupId === row.form_group_id &&
            form.kind === row.form_kind &&
            form.title === row.form_title,
        ) ||
        (row.record_status === 'preview' && !isPreview(row.source, row.platform)) ||
        (row.record_status !== 'preview' && isPreview(row.source, row.platform)) ||
        (row.record_status !== 'archived' &&
          row.record_status !== 'unverified' &&
          archivedAt !== null) ||
        ![
          digest(
            JSON.stringify({
              submittedAt,
              source: row.source,
              platform: row.platform,
              recordStatus: row.record_status,
              archivedAt,
              data,
            }),
          ),
          ...(archivedAt === null && row.record_status !== 'archived'
            ? [
                digest(
                  JSON.stringify({
                    submittedAt,
                    source: row.source,
                    platform: row.platform,
                    recordStatus: row.record_status,
                    data,
                  }),
                ),
              ]
            : []),
        ].includes(row.source_hash)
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
        archivedAt,
        dataJson: row.data_json,
        sourceReadAt,
      };
    });
    if (
      sync.sourceCompleteness === 'complete' &&
      forms.some(
        (form) =>
          rows.filter((row) => row.threadId === form.threadId && row.formId === form.formId)
            .length !== form.submissionCount,
      )
    )
      throw new FoundationError('INVALID_STORED_WIKI_FORM');
    const hasUnverifiedRows = rows.some((row) => row.recordStatus === 'unverified');
    return {
      catalog,
      forms,
      rows: hasUnverifiedRows ? rows.filter((row) => row.recordStatus !== 'unverified') : rows,
      sourceCompleteness:
        hasUnverifiedRows && sync.sourceCompleteness === 'complete'
          ? 'not_established'
          : sync.sourceCompleteness,
    };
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
