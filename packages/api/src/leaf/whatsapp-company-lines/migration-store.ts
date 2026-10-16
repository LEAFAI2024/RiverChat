import { createHash } from 'node:crypto';
import type { PostgresClient, PostgresPool } from './postgres';
import { PostgresTransactionRollbackError } from './postgres';
import type {
  LegacyWhatsAppBindingEvidence,
  LegacyWhatsAppInventoryGap,
  LegacyWhatsAppMigrationLedgerEntry,
  LegacyWhatsAppSourceScope,
  MigrationQuarantineReason,
  VerifiedLegacyWhatsAppBindingEvidence,
} from './migration';
import {
  buildLegacyWhatsAppMigrationLedger,
  validateLegacyWhatsAppInventoryGaps,
} from './migration';
import { WhatsAppCompanyLineError } from './types';
import { FoundationError } from '../foundation/types';

export interface LegacyWhatsAppMigrationLedgerSnapshot {
  readonly entry: LegacyWhatsAppMigrationLedgerEntry;
  readonly inventoriedByUserId: string;
  readonly observedAt: string;
}

export interface PersistedLegacyWhatsAppMigrationLedgerSnapshot {
  readonly snapshotId: string;
  readonly ledgerEntryId: string;
  readonly disposition: 'eligible' | 'quarantined';
  readonly inserted: boolean;
}

export interface LegacyWhatsAppMigrationLedgerReviewItem {
  readonly snapshotId: string;
  readonly ledgerEntryId: string;
  readonly sourceScope: LegacyWhatsAppSourceScope;
  readonly sourceRecordCounts: readonly {
    readonly recordKind: string;
    readonly recordCount: number;
  }[];
  readonly inventoryGaps: readonly LegacyWhatsAppInventoryGap[];
  readonly inventoryCompleteness: 'complete' | 'incomplete';
  readonly disposition: 'eligible' | 'quarantined';
  readonly quarantineReasons: readonly MigrationQuarantineReason[];
  readonly identityEvidenceStatus: 'missing' | 'ambiguous' | 'unverified' | 'verified';
  readonly sourceReadOnly: true;
  readonly migrationWriteAuthorized: false;
  readonly reviewState: 'read_only' | null;
  readonly inventoriedByUserId: string;
  readonly observedAt: string;
}

interface LegacySourceWriteState {
  readonly disposition: string;
  readonly source_read_only: boolean;
  readonly migration_write_authorized: boolean;
  readonly review_state: string | null;
}

/**
 * Prevents legacy capture/send mutations when the latest inventory snapshot quarantines a
 * personal source. Reads and derived analysis remain available; company-line operations use
 * their separate tenant/line/generation store and do not call this guard.
 */
export async function assertLegacyWhatsAppSourceWritable(
  client: Pick<PostgresClient, 'query'>,
  scope: Pick<LegacyWhatsAppSourceScope, 'tenantId' | 'riverUserId' | 'accountId'>,
): Promise<void> {
  if (
    !isOpaque(scope?.tenantId) ||
    !isOpaque(scope?.riverUserId) ||
    typeof scope?.accountId !== 'string' ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(scope.accountId)
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }

  const result = await client.query<LegacySourceWriteState>(
    `SELECT ledger.disposition,ledger.source_read_only,ledger.migration_write_authorized,
        quarantine.review_state
       FROM leaf_whatsapp_company.legacy_migration_ledger AS ledger
       LEFT JOIN leaf_whatsapp_company.legacy_migration_quarantine AS quarantine
         ON quarantine.snapshot_id=ledger.snapshot_id
       WHERE ledger.source_tenant_id=$1 AND ledger.source_river_user_id=$2
         AND ledger.source_account_id=$3 AND ledger.source_id='leaf_whatsapp.postgres.v1'
       ORDER BY ledger.observed_at DESC,ledger.snapshot_id DESC LIMIT 1`,
    [scope.tenantId, scope.riverUserId, scope.accountId],
  );
  if (!Array.isArray(result.rows) || result.rows.length > 1) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const state = result.rows[0];
  if (state === undefined) return;
  if (
    state.source_read_only !== true ||
    state.migration_write_authorized !== false ||
    (state.disposition !== 'eligible' && state.disposition !== 'quarantined') ||
    (state.disposition === 'eligible' && state.review_state !== null) ||
    (state.disposition === 'quarantined' && state.review_state !== 'read_only')
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  if (state.disposition === 'quarantined') {
    throw new FoundationError('WHATSAPP_ACCOUNT_QUARANTINED');
  }
  throw new FoundationError('WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY');
}

const quarantineReasonSet = new Set<MigrationQuarantineReason>([
  'source_inventory_incomplete',
  'identity_evidence_missing',
  'identity_evidence_ambiguous',
  'identity_evidence_unverified',
  'identity_evidence_scope_missing',
  'identity_evidence_scope_mismatch',
  'company_line_tenant_mismatch',
  'phone_identity_evidence_mismatch',
]);

const migrationDispositionSet = new Set(['eligible', 'quarantined']);
const inventoryCompletenessSet = new Set(['complete', 'incomplete']);
const identityEvidenceStatusSet = new Set(['missing', 'ambiguous', 'unverified', 'verified']);

function isOpaque(value: unknown, maxLength = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !hasControlCharacter(value)
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isCanonicalTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(Date.parse(value)).toISOString() === value
  );
}

function verifiedEvidence(
  entry: Extract<LegacyWhatsAppMigrationLedgerEntry, { disposition: 'eligible' }>,
): VerifiedLegacyWhatsAppBindingEvidence {
  return {
    verificationStatus: 'verified',
    sourceScope: entry.sourceScope,
    targetLine: entry.targetLine,
    phoneIdentityEvidence: entry.phoneIdentityEvidence,
    bindingEvidence: entry.bindingEvidence,
  };
}

function assertDecision(entry: LegacyWhatsAppMigrationLedgerEntry): void {
  if (
    !entry ||
    typeof entry !== 'object' ||
    entry.migrationWriteAuthorized !== false ||
    entry.sourceReadOnly !== true
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
  if (entry.disposition === 'eligible') {
    const [rechecked] = buildLegacyWhatsAppMigrationLedger([
      {
        sourceScope: entry.sourceScope,
        sourceRecordCounts: entry.sourceRecordCounts,
        inventoryGaps: entry.inventoryGaps,
        inventoryCompleteness: entry.inventoryCompleteness,
        identityEvidence: verifiedEvidence(entry),
      },
    ]);
    if (
      !rechecked ||
      rechecked.disposition !== 'eligible' ||
      rechecked.ledgerEntryId !== entry.ledgerEntryId ||
      JSON.stringify(rechecked.sourceRecordCounts) !== JSON.stringify(entry.sourceRecordCounts) ||
      JSON.stringify(rechecked.inventoryGaps) !== JSON.stringify(entry.inventoryGaps) ||
      rechecked.targetLine.lineId !== entry.targetLine.lineId ||
      rechecked.targetLine.identityGeneration !== entry.targetLine.identityGeneration ||
      rechecked.targetLine.e164PhoneNumber !== entry.targetLine.e164PhoneNumber ||
      rechecked.bindingEvidence.sourceReference !== entry.bindingEvidence.sourceReference ||
      rechecked.phoneIdentityEvidence.verificationReference !==
        entry.phoneIdentityEvidence.verificationReference
    ) {
      throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
    }
    return;
  }

  if (
    entry.disposition !== 'quarantined' ||
    !Array.isArray(entry.quarantineReasons) ||
    entry.quarantineReasons.length === 0 ||
    entry.quarantineReasons.some((reason) => !quarantineReasonSet.has(reason)) ||
    'targetLine' in entry ||
    'phoneIdentityEvidence' in entry ||
    'bindingEvidence' in entry
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }

  if (
    entry.identityEvidenceStatus !== 'missing' &&
    entry.identityEvidenceStatus !== 'ambiguous' &&
    entry.identityEvidenceStatus !== 'unverified' &&
    entry.identityEvidenceStatus !== 'verified'
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
  if (entry.identityEvidenceReference !== undefined && !isOpaque(entry.identityEvidenceReference)) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
  let evidence: LegacyWhatsAppBindingEvidence | undefined;
  switch (entry.identityEvidenceStatus) {
    case 'verified':
      if (!entry.verifiedIdentityEvidence) {
        throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
      }
      evidence = entry.verifiedIdentityEvidence;
      break;
    case 'missing':
      if ('verifiedIdentityEvidence' in entry) {
        throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
      }
      evidence = undefined;
      break;
    case 'ambiguous':
    case 'unverified':
      if ('verifiedIdentityEvidence' in entry) {
        throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
      }
      evidence = {
        verificationStatus: entry.identityEvidenceStatus,
        sourceScope: entry.sourceScope,
        ...(entry.identityEvidenceReference === undefined
          ? {}
          : { evidenceReference: entry.identityEvidenceReference }),
      };
      break;
    default:
      throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
  const [rechecked] = buildLegacyWhatsAppMigrationLedger([
    {
      sourceScope: entry.sourceScope,
      sourceRecordCounts: entry.sourceRecordCounts,
      inventoryGaps: entry.inventoryGaps,
      inventoryCompleteness: entry.inventoryCompleteness,
      identityEvidence: evidence,
    },
  ]);
  if (
    !rechecked ||
    rechecked.disposition !== 'quarantined' ||
    rechecked.ledgerEntryId !== entry.ledgerEntryId ||
    JSON.stringify(rechecked.sourceRecordCounts) !== JSON.stringify(entry.sourceRecordCounts) ||
    JSON.stringify(rechecked.inventoryGaps) !== JSON.stringify(entry.inventoryGaps) ||
    rechecked.identityEvidenceStatus !== entry.identityEvidenceStatus ||
    rechecked.identityEvidenceReference !== entry.identityEvidenceReference ||
    JSON.stringify(
      rechecked.disposition === 'quarantined' ? rechecked.verifiedIdentityEvidence : undefined,
    ) !== JSON.stringify(entry.verifiedIdentityEvidence) ||
    rechecked.quarantineReasons.length !== entry.quarantineReasons.length ||
    rechecked.quarantineReasons.some((reason, index) => reason !== entry.quarantineReasons[index])
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
}

function verifiedEvidenceIdentity(
  evidence: VerifiedLegacyWhatsAppBindingEvidence | undefined,
): readonly unknown[] | null {
  if (!evidence) return null;
  const phone = evidence.phoneIdentityEvidence;
  return [
    evidence.verificationStatus,
    [
      evidence.sourceScope.tenantId,
      evidence.sourceScope.riverUserId,
      evidence.sourceScope.accountId,
      evidence.sourceScope.sourceId,
    ],
    [
      evidence.targetLine.tenantId,
      evidence.targetLine.lineId,
      evidence.targetLine.identityGeneration,
      evidence.targetLine.e164PhoneNumber,
    ],
    [
      phone.verificationStatus,
      phone.tenantId,
      phone.lineId,
      phone.identityGeneration,
      phone.providerAccountReference,
      phone.observedPhoneNumber,
      phone.observedAt,
      phone.sourceKind,
      phone.sourceReference,
      phone.verifiedAt,
      phone.verifiedByUserId,
      phone.verificationReference,
    ],
    [
      evidence.bindingEvidence.sourceKind,
      evidence.bindingEvidence.sourceReference,
      evidence.bindingEvidence.verifiedAt,
    ],
  ];
}

function createSnapshotId(input: LegacyWhatsAppMigrationLedgerSnapshot): string {
  const entry = input.entry;
  const proof =
    entry.disposition === 'eligible' ? verifiedEvidence(entry) : entry.verifiedIdentityEvidence;
  const identity = JSON.stringify([
    entry.ledgerEntryId,
    entry.ledgerVersion,
    [
      entry.sourceScope.tenantId,
      entry.sourceScope.riverUserId,
      entry.sourceScope.accountId,
      entry.sourceScope.sourceId,
    ],
    entry.sourceRecordCounts.map(({ recordKind, recordCount }) => [recordKind, recordCount]),
    entry.inventoryGaps.map((gap) =>
      gap.reason === 'scope_columns_missing'
        ? [gap.source, gap.reason, gap.missingColumns]
        : [gap.source, gap.reason],
    ),
    entry.inventoryCompleteness,
    entry.disposition,
    entry.disposition === 'quarantined' ? entry.quarantineReasons : [],
    entry.identityEvidenceStatus,
    entry.identityEvidenceReference ?? null,
    verifiedEvidenceIdentity(proof),
    entry.disposition === 'eligible'
      ? [
          entry.targetLine.lineId,
          entry.targetLine.identityGeneration,
          entry.targetLine.e164PhoneNumber,
          entry.bindingEvidence.sourceReference,
        ]
      : [null, null, null, null],
    true,
    false,
    input.inventoriedByUserId,
    input.observedAt,
  ]);
  return createHash('sha256').update(identity, 'utf8').digest('hex');
}

/** Appends an identifier/count-only review snapshot. It never copies or mutates legacy data. */
export async function persistLegacyWhatsAppMigrationLedgerSnapshot(
  pool: PostgresPool,
  input: LegacyWhatsAppMigrationLedgerSnapshot,
): Promise<PersistedLegacyWhatsAppMigrationLedgerSnapshot> {
  if (
    !input ||
    typeof input !== 'object' ||
    !isOpaque(input.inventoriedByUserId) ||
    !isCanonicalTimestamp(input.observedAt)
  ) {
    throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
  }
  assertDecision(input.entry);
  const entry = input.entry;
  const disposition = entry.disposition;
  const ledgerEntryId = entry.ledgerEntryId;
  const snapshotId = createSnapshotId(input);
  let verifiedIdentityEvidence: VerifiedLegacyWhatsAppBindingEvidence | null = null;
  if (entry.identityEvidenceStatus === 'verified') {
    if (disposition === 'eligible') {
      verifiedIdentityEvidence = verifiedEvidence(entry);
    } else {
      if (!entry.verifiedIdentityEvidence) {
        throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_INVALID');
      }
      verifiedIdentityEvidence = entry.verifiedIdentityEvidence;
    }
  }
  const values = [
    snapshotId,
    entry.ledgerEntryId,
    entry.ledgerVersion,
    entry.sourceScope.tenantId,
    entry.sourceScope.riverUserId,
    entry.sourceScope.accountId,
    entry.sourceScope.sourceId,
    JSON.stringify(entry.sourceRecordCounts),
    entry.inventoryCompleteness,
    disposition,
    JSON.stringify(disposition === 'quarantined' ? entry.quarantineReasons : []),
    entry.identityEvidenceStatus,
    entry.identityEvidenceReference ?? null,
    verifiedIdentityEvidence === null ? null : JSON.stringify(verifiedIdentityEvidence),
    disposition === 'eligible' ? entry.targetLine.lineId : null,
    disposition === 'eligible' ? entry.targetLine.identityGeneration : null,
    disposition === 'eligible' ? entry.targetLine.e164PhoneNumber : null,
    disposition === 'eligible' ? entry.bindingEvidence.sourceReference : null,
    input.inventoriedByUserId,
    input.observedAt,
    JSON.stringify(entry.inventoryGaps),
  ];
  const client = await pool.connect();
  let inserted = false;
  let begun = false;
  let discard: Error | boolean | undefined;
  try {
    await client.query('BEGIN');
    begun = true;
    const result = await client.query(
      `INSERT INTO leaf_whatsapp_company.legacy_migration_ledger
        (snapshot_id,ledger_entry_id,ledger_version,source_tenant_id,source_river_user_id,
          source_account_id,source_id,source_record_counts,inventory_completeness,disposition,
          quarantine_reasons,identity_evidence_status,identity_evidence_reference,
          verified_identity_evidence,
          target_line_id,target_identity_generation,target_phone_number,evidence_reference,
          source_read_only,migration_write_authorized,inventoried_by_user_id,observed_at,
          inventory_gaps)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15,$16,$17,$18,true,false,$19,$20,$21::jsonb)
        ON CONFLICT (snapshot_id) DO NOTHING`,
      values,
    );
    inserted = result.rowCount === 1;
    if (!inserted) {
      const existing = await client.query<{ snapshot_id: string; payload_matches: boolean }>(
        `SELECT snapshot_id,
          (ledger_entry_id IS NOT DISTINCT FROM $2
            AND ledger_version IS NOT DISTINCT FROM $3
            AND source_tenant_id IS NOT DISTINCT FROM $4
            AND source_river_user_id IS NOT DISTINCT FROM $5
            AND source_account_id IS NOT DISTINCT FROM $6
            AND source_id IS NOT DISTINCT FROM $7
            AND source_record_counts IS NOT DISTINCT FROM $8::jsonb
            AND inventory_completeness IS NOT DISTINCT FROM $9
            AND disposition IS NOT DISTINCT FROM $10
            AND quarantine_reasons IS NOT DISTINCT FROM $11::jsonb
            AND identity_evidence_status IS NOT DISTINCT FROM $12
            AND identity_evidence_reference IS NOT DISTINCT FROM $13
            AND verified_identity_evidence IS NOT DISTINCT FROM $14::jsonb
            AND target_line_id IS NOT DISTINCT FROM $15
            AND target_identity_generation IS NOT DISTINCT FROM $16
            AND target_phone_number IS NOT DISTINCT FROM $17
            AND evidence_reference IS NOT DISTINCT FROM $18
            AND source_read_only IS TRUE
            AND migration_write_authorized IS FALSE
            AND inventoried_by_user_id IS NOT DISTINCT FROM $19
            AND observed_at IS NOT DISTINCT FROM $20
            AND inventory_gaps IS NOT DISTINCT FROM $21::jsonb) AS payload_matches
          FROM leaf_whatsapp_company.legacy_migration_ledger
          WHERE snapshot_id=$1 FOR SHARE`,
        values,
      );
      if (
        existing.rows.length !== 1 ||
        existing.rows[0].snapshot_id !== snapshotId ||
        existing.rows[0].payload_matches !== true
      ) {
        throw new WhatsAppCompanyLineError('MIGRATION_LEDGER_CONFLICT');
      }
    }
    if (disposition === 'quarantined') {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.legacy_migration_quarantine (snapshot_id)
          VALUES ($1) ON CONFLICT (snapshot_id) DO NOTHING`,
        [snapshotId],
      );
    }
    await client.query('COMMIT');
    begun = false;
    return {
      snapshotId,
      ledgerEntryId,
      disposition,
      inserted,
    };
  } catch (error) {
    if (begun) {
      try {
        await client.query('ROLLBACK');
        begun = false;
      } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : true;
        throw new PostgresTransactionRollbackError(
          'WhatsApp migration ledger transaction and rollback both failed',
          error,
          rollbackError,
        );
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

interface MigrationLedgerReviewRow {
  readonly snapshot_id: string;
  readonly ledger_entry_id: string;
  readonly source_tenant_id: string;
  readonly source_river_user_id: string;
  readonly source_account_id: string;
  readonly source_id: string;
  readonly source_record_counts: unknown;
  readonly inventory_gaps: unknown;
  readonly inventory_completeness: string;
  readonly disposition: string;
  readonly quarantine_reasons: unknown;
  readonly identity_evidence_status: string;
  readonly source_read_only: boolean;
  readonly migration_write_authorized: boolean;
  readonly review_state: string | null;
  readonly inventoried_by_user_id: string;
  readonly observed_at: string;
}

function reviewCounts(
  value: unknown,
): LegacyWhatsAppMigrationLedgerReviewItem['sourceRecordCounts'] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const items: readonly unknown[] = value;
  const seen = new Set<string>();
  const counts: { recordKind: string; recordCount: number }[] = [];
  for (const item of items) {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('recordKind' in item) ||
      !('recordCount' in item) ||
      !isOpaque(item.recordKind, 128) ||
      !Number.isSafeInteger(item.recordCount) ||
      (item.recordCount as number) < 0 ||
      seen.has(item.recordKind)
    ) {
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    }
    const recordKind = item.recordKind;
    const recordCount = item.recordCount;
    if (typeof recordKind !== 'string' || typeof recordCount !== 'number') {
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    }
    seen.add(recordKind);
    counts.push({ recordKind, recordCount });
  }
  return counts;
}

function reviewReasons(value: unknown): readonly MigrationQuarantineReason[] {
  if (!Array.isArray(value)) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const reasons: readonly unknown[] = value;
  const validated: MigrationQuarantineReason[] = [];
  for (const reason of reasons) {
    if (
      typeof reason !== 'string' ||
      !quarantineReasonSet.has(reason as MigrationQuarantineReason)
    ) {
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    }
    validated.push(reason as MigrationQuarantineReason);
  }
  return validated;
}

function reviewInventoryGaps(value: unknown): readonly LegacyWhatsAppInventoryGap[] {
  try {
    return validateLegacyWhatsAppInventoryGaps(value);
  } catch {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
}

function migrationLedgerReviewItem(
  row: MigrationLedgerReviewRow,
  tenantId: string,
): LegacyWhatsAppMigrationLedgerReviewItem {
  const sourceRecordCounts = reviewCounts(row.source_record_counts);
  const inventoryGaps = reviewInventoryGaps(row.inventory_gaps);
  const quarantineReasons = reviewReasons(row.quarantine_reasons);
  if (
    row.source_tenant_id !== tenantId ||
    !/^[\da-f]{64}$/.test(row.snapshot_id) ||
    !isOpaque(row.ledger_entry_id) ||
    !isOpaque(row.source_river_user_id) ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(row.source_account_id) ||
    !isOpaque(row.source_id) ||
    !inventoryCompletenessSet.has(row.inventory_completeness) ||
    !migrationDispositionSet.has(row.disposition) ||
    !identityEvidenceStatusSet.has(row.identity_evidence_status) ||
    row.source_read_only !== true ||
    row.migration_write_authorized !== false ||
    !isOpaque(row.inventoried_by_user_id) ||
    !isCanonicalTimestamp(row.observed_at) ||
    (row.disposition === 'quarantined' &&
      (quarantineReasons.length === 0 || row.review_state !== 'read_only')) ||
    (row.disposition === 'eligible' && (quarantineReasons.length > 0 || row.review_state !== null))
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  return {
    snapshotId: row.snapshot_id,
    ledgerEntryId: row.ledger_entry_id,
    sourceScope: {
      tenantId: row.source_tenant_id,
      riverUserId: row.source_river_user_id,
      accountId: row.source_account_id,
      sourceId: row.source_id,
    },
    sourceRecordCounts,
    inventoryGaps,
    inventoryCompleteness: row.inventory_completeness as 'complete' | 'incomplete',
    disposition: row.disposition as 'eligible' | 'quarantined',
    quarantineReasons,
    identityEvidenceStatus:
      row.identity_evidence_status as LegacyWhatsAppMigrationLedgerReviewItem['identityEvidenceStatus'],
    sourceReadOnly: true,
    migrationWriteAuthorized: false,
    reviewState: row.review_state as 'read_only' | null,
    inventoriedByUserId: row.inventoried_by_user_id,
    observedAt: row.observed_at,
  };
}

/** Reads bounded, tenant-scoped ledger metadata; legacy source bodies and identity proof are not returned. */
export async function listLegacyWhatsAppMigrationLedgerSnapshots(
  pool: PostgresPool,
  tenantId: string,
): Promise<readonly LegacyWhatsAppMigrationLedgerReviewItem[]> {
  if (!isOpaque(tenantId)) throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');
  const client = await pool.connect();
  try {
    const result = await client.query<MigrationLedgerReviewRow>(
      `SELECT ledger.snapshot_id,ledger.ledger_entry_id,ledger.source_tenant_id,
        ledger.source_river_user_id,ledger.source_account_id::text,ledger.source_id,
        ledger.source_record_counts,ledger.inventory_completeness,ledger.disposition,
        ledger.inventory_gaps,
        ledger.quarantine_reasons,ledger.identity_evidence_status,ledger.source_read_only,
        ledger.migration_write_authorized,quarantine.review_state,ledger.inventoried_by_user_id,
        to_char(ledger.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at
       FROM leaf_whatsapp_company.legacy_migration_ledger AS ledger
       LEFT JOIN leaf_whatsapp_company.legacy_migration_quarantine AS quarantine
         ON quarantine.snapshot_id=ledger.snapshot_id
       WHERE ledger.source_tenant_id=$1
       ORDER BY ledger.observed_at DESC,ledger.snapshot_id DESC LIMIT 200`,
      [tenantId],
    );
    if (!Array.isArray(result.rows)) throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    return result.rows.map((row) => migrationLedgerReviewItem(row, tenantId));
  } finally {
    client.release();
  }
}

export type { LegacyWhatsAppSourceScope };
