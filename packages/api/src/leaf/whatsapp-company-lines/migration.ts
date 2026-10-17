import { createHash } from 'node:crypto';

import type { VerifiedPhoneIdentityEvidence } from './types';

const ledgerVersion = 1 as const;
const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const e164Pattern = /^\+[1-9]\d{1,14}$/;

export interface LegacyWhatsAppSourceScope {
  readonly tenantId: string;
  readonly riverUserId: string;
  readonly accountId: string;
  readonly sourceId: string;
}

export interface LegacyWhatsAppSourceRecordCount {
  readonly recordKind: string;
  readonly recordCount: number;
}

export type LegacyWhatsAppInventoryGap =
  | {
      readonly source: string;
      readonly reason: 'source_table_missing';
    }
  | {
      readonly source: string;
      readonly reason: 'scope_columns_missing';
      readonly missingColumns: readonly string[];
    }
  | {
      readonly source: string;
      readonly reason: 'external_store_not_inventoried';
    }
  | {
      readonly source: string;
      readonly reason: 'source_scope_unregistered';
    };

export interface VerifiedLegacyWhatsAppBindingEvidence {
  readonly verificationStatus: 'verified';
  readonly sourceScope: LegacyWhatsAppSourceScope;
  readonly targetLine: {
    readonly tenantId: string;
    readonly lineId: string;
    readonly identityGeneration: number;
    readonly e164PhoneNumber: string;
  };
  readonly phoneIdentityEvidence: VerifiedPhoneIdentityEvidence;
  readonly bindingEvidence: {
    readonly sourceKind: string;
    readonly sourceReference: string;
    readonly verifiedAt: string;
  };
}

export interface UnverifiedLegacyWhatsAppBindingEvidence {
  readonly verificationStatus: 'unverified' | 'ambiguous';
  readonly sourceScope?: LegacyWhatsAppSourceScope;
  readonly evidenceReference?: string;
}

export type LegacyWhatsAppBindingEvidence =
  VerifiedLegacyWhatsAppBindingEvidence | UnverifiedLegacyWhatsAppBindingEvidence;

export interface LegacyWhatsAppInventoryRecord {
  readonly sourceScope: LegacyWhatsAppSourceScope;
  readonly sourceRecordCounts: readonly LegacyWhatsAppSourceRecordCount[];
  readonly inventoryCompleteness: 'complete' | 'incomplete';
  readonly inventoryGaps?: readonly LegacyWhatsAppInventoryGap[];
  readonly identityEvidence?: LegacyWhatsAppBindingEvidence | null;
}

export type MigrationQuarantineReason =
  | 'source_inventory_incomplete'
  | 'identity_evidence_missing'
  | 'identity_evidence_ambiguous'
  | 'identity_evidence_unverified'
  | 'identity_evidence_scope_missing'
  | 'identity_evidence_scope_mismatch'
  | 'company_line_tenant_mismatch'
  | 'phone_identity_evidence_mismatch';

export interface LegacyWhatsAppMigrationLedgerBase {
  readonly ledgerVersion: typeof ledgerVersion;
  readonly ledgerEntryId: string;
  readonly sourceScope: LegacyWhatsAppSourceScope;
  readonly sourceRecordCounts: readonly LegacyWhatsAppSourceRecordCount[];
  readonly inventoryGaps: readonly LegacyWhatsAppInventoryGap[];
  readonly inventoryCompleteness: 'complete' | 'incomplete';
  readonly sourceReadOnly: true;
  readonly migrationWriteAuthorized: false;
  readonly identityEvidenceStatus: 'missing' | 'ambiguous' | 'unverified' | 'verified';
  readonly identityEvidenceReference?: string;
}

export interface EligibleLegacyWhatsAppMigrationLedgerEntry extends LegacyWhatsAppMigrationLedgerBase {
  readonly disposition: 'eligible';
  readonly quarantineReasons: readonly [];
  readonly targetLine: {
    readonly tenantId: string;
    readonly lineId: string;
    readonly identityGeneration: number;
    readonly e164PhoneNumber: string;
  };
  readonly bindingEvidence: VerifiedLegacyWhatsAppBindingEvidence['bindingEvidence'];
  readonly phoneIdentityEvidence: VerifiedPhoneIdentityEvidence;
}

export interface QuarantinedLegacyWhatsAppMigrationLedgerEntry extends LegacyWhatsAppMigrationLedgerBase {
  readonly disposition: 'quarantined';
  readonly quarantineReasons: readonly [MigrationQuarantineReason, ...MigrationQuarantineReason[]];
  /** Preserved proof for verified identities quarantined for another reason, such as incomplete inventory. */
  readonly verifiedIdentityEvidence?: VerifiedLegacyWhatsAppBindingEvidence;
  readonly targetLine?: never;
  readonly bindingEvidence?: never;
  readonly phoneIdentityEvidence?: never;
}

export type LegacyWhatsAppMigrationLedgerEntry =
  EligibleLegacyWhatsAppMigrationLedgerEntry | QuarantinedLegacyWhatsAppMigrationLedgerEntry;

export type LegacyWhatsAppMigrationDecisionErrorCode =
  | 'INVALID_INVENTORY'
  | 'INVALID_SOURCE_SCOPE'
  | 'INVALID_SOURCE_ACCOUNT_ID'
  | 'INVALID_SOURCE_RECORD_COUNTS'
  | 'INVALID_INVENTORY_GAPS'
  | 'DUPLICATE_SOURCE_RECORD_KIND'
  | 'INVALID_INVENTORY_COMPLETENESS'
  | 'INVALID_BINDING_EVIDENCE'
  | 'DUPLICATE_SOURCE_SCOPE'
  | 'LEDGER_ID_COLLISION';

export class LegacyWhatsAppMigrationDecisionError extends Error {
  constructor(readonly code: LegacyWhatsAppMigrationDecisionErrorCode) {
    super(code);
    this.name = 'LegacyWhatsAppMigrationDecisionError';
  }
}

interface NormalizedVerifiedEvidence {
  readonly evidence: VerifiedLegacyWhatsAppBindingEvidence;
  readonly evidenceStatus: 'verified';
  readonly evidenceReference: string;
  readonly quarantineReasons: readonly MigrationQuarantineReason[];
}

interface NormalizedNonVerifiedEvidence {
  readonly evidenceStatus: 'missing' | 'ambiguous' | 'unverified';
  readonly evidenceReference?: string;
  readonly quarantineReasons: readonly MigrationQuarantineReason[];
}

type NormalizedEvidence = NormalizedVerifiedEvidence | NormalizedNonVerifiedEvidence;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function isOpaqueIdentifier(value: unknown, maxLength = 512): value is string {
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
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    return false;
  }
  return new Date(Date.parse(value)).toISOString() === value;
}

function normalizeSourceScope(value: unknown): LegacyWhatsAppSourceScope {
  if (!isRecord(value)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_SCOPE');
  }

  const { tenantId, riverUserId, accountId, sourceId } = value;
  if (
    !isOpaqueIdentifier(tenantId) ||
    !isOpaqueIdentifier(riverUserId) ||
    !isOpaqueIdentifier(sourceId)
  ) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_SCOPE');
  }
  if (typeof accountId !== 'string' || !uuidPattern.test(accountId)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_ACCOUNT_ID');
  }

  return { tenantId, riverUserId, accountId, sourceId };
}

function sameSourceScope(
  left: LegacyWhatsAppSourceScope,
  right: LegacyWhatsAppSourceScope,
): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.riverUserId === right.riverUserId &&
    left.accountId === right.accountId &&
    left.sourceId === right.sourceId
  );
}

function sourceScopeKey(scope: LegacyWhatsAppSourceScope): string {
  return JSON.stringify([scope.tenantId, scope.riverUserId, scope.accountId, scope.sourceId]);
}

function normalizeSourceRecordCounts(value: unknown): readonly LegacyWhatsAppSourceRecordCount[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_RECORD_COUNTS');
  }

  const seenRecordKinds = new Set<string>();
  const counts: LegacyWhatsAppSourceRecordCount[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_RECORD_COUNTS');
    }
    const { recordKind, recordCount } = item;
    if (!isOpaqueIdentifier(recordKind, 128)) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_RECORD_COUNTS');
    }
    if (!isNonNegativeSafeInteger(recordCount)) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_SOURCE_RECORD_COUNTS');
    }
    if (seenRecordKinds.has(recordKind)) {
      throw new LegacyWhatsAppMigrationDecisionError('DUPLICATE_SOURCE_RECORD_KIND');
    }
    seenRecordKinds.add(recordKind);
    counts.push({ recordKind, recordCount });
  }

  return counts.sort((left, right) => compareText(left.recordKind, right.recordKind));
}

export function validateLegacyWhatsAppInventoryGaps(
  value: unknown,
): readonly LegacyWhatsAppInventoryGap[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
  }

  const allowedReasons = new Set([
    'source_table_missing',
    'scope_columns_missing',
    'external_store_not_inventoried',
    'source_scope_unregistered',
  ]);
  const allowedScopeColumns = new Set(['tenant_id', 'river_user_id', 'account_id']);
  const seen = new Set<string>();
  const gaps: LegacyWhatsAppInventoryGap[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isOpaqueIdentifier(item.source) ||
      typeof item.reason !== 'string' ||
      !allowedReasons.has(item.reason)
    ) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
    }

    const key = JSON.stringify([item.source, item.reason]);
    if (seen.has(key)) throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
    seen.add(key);

    if (item.reason === 'scope_columns_missing') {
      if (
        !Array.isArray(item.missingColumns) ||
        item.missingColumns.length === 0 ||
        item.missingColumns.some(
          (column) => typeof column !== 'string' || !allowedScopeColumns.has(column),
        ) ||
        new Set(item.missingColumns).size !== item.missingColumns.length
      ) {
        throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
      }
      gaps.push({
        source: item.source,
        reason: item.reason,
        missingColumns: [...item.missingColumns].sort(compareText),
      });
      continue;
    }

    if (
      item.reason !== 'source_table_missing' &&
      item.reason !== 'external_store_not_inventoried' &&
      item.reason !== 'source_scope_unregistered'
    ) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
    }
    if ('missingColumns' in item) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_GAPS');
    }
    gaps.push({ source: item.source, reason: item.reason });
  }

  return gaps.sort(
    (left, right) =>
      compareText(left.source, right.source) || compareText(left.reason, right.reason),
  );
}

function normalizePhoneIdentityEvidence(value: unknown): VerifiedPhoneIdentityEvidence {
  if (!isRecord(value)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }
  const {
    verificationStatus,
    tenantId,
    lineId,
    identityGeneration,
    providerAccountReference,
    observedPhoneNumber,
    observedAt,
    sourceKind,
    sourceReference,
    verifiedAt,
    verifiedByUserId,
    verificationReference,
  } = value;

  if (
    verificationStatus !== 'verified' ||
    !isOpaqueIdentifier(tenantId) ||
    !isOpaqueIdentifier(lineId) ||
    !uuidPattern.test(lineId) ||
    !isPositiveSafeInteger(identityGeneration) ||
    !isOpaqueIdentifier(providerAccountReference) ||
    typeof observedPhoneNumber !== 'string' ||
    !e164Pattern.test(observedPhoneNumber) ||
    !isCanonicalTimestamp(observedAt) ||
    !isOpaqueIdentifier(sourceKind) ||
    !isOpaqueIdentifier(sourceReference) ||
    !isCanonicalTimestamp(verifiedAt) ||
    !isOpaqueIdentifier(verifiedByUserId) ||
    !isOpaqueIdentifier(verificationReference)
  ) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  return {
    verificationStatus: 'verified',
    tenantId,
    lineId,
    identityGeneration,
    providerAccountReference,
    observedPhoneNumber,
    observedAt,
    sourceKind,
    sourceReference,
    verifiedAt,
    verifiedByUserId,
    verificationReference,
  };
}

function normalizeVerifiedBindingEvidence(
  value: Record<string, unknown>,
): VerifiedLegacyWhatsAppBindingEvidence {
  const sourceScope = normalizeSourceScope(value.sourceScope);
  if (!isRecord(value.targetLine) || !isRecord(value.bindingEvidence)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  const { tenantId, lineId, identityGeneration, e164PhoneNumber } = value.targetLine;
  if (
    !isOpaqueIdentifier(tenantId) ||
    !isOpaqueIdentifier(lineId) ||
    !uuidPattern.test(lineId) ||
    !isPositiveSafeInteger(identityGeneration) ||
    typeof e164PhoneNumber !== 'string' ||
    !e164Pattern.test(e164PhoneNumber)
  ) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  const { sourceKind, sourceReference, verifiedAt } = value.bindingEvidence;
  if (
    !isOpaqueIdentifier(sourceKind) ||
    !isOpaqueIdentifier(sourceReference) ||
    !isCanonicalTimestamp(verifiedAt)
  ) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  return {
    verificationStatus: 'verified',
    sourceScope,
    targetLine: {
      tenantId,
      lineId,
      identityGeneration,
      e164PhoneNumber,
    },
    phoneIdentityEvidence: normalizePhoneIdentityEvidence(value.phoneIdentityEvidence),
    bindingEvidence: { sourceKind, sourceReference, verifiedAt },
  };
}

function normalizeNonVerifiedEvidence(
  value: Record<string, unknown>,
  verificationStatus: 'ambiguous' | 'unverified',
  sourceScope: LegacyWhatsAppSourceScope,
): NormalizedNonVerifiedEvidence {
  const quarantineReasons: MigrationQuarantineReason[] = [
    verificationStatus === 'ambiguous'
      ? 'identity_evidence_ambiguous'
      : 'identity_evidence_unverified',
  ];
  if (value.sourceScope === undefined) {
    quarantineReasons.push('identity_evidence_scope_missing');
  } else {
    const evidenceScope = normalizeSourceScope(value.sourceScope);
    if (!sameSourceScope(evidenceScope, sourceScope)) {
      quarantineReasons.push('identity_evidence_scope_mismatch');
    }
  }

  let evidenceReference: string | undefined;
  if (value.evidenceReference !== undefined) {
    if (!isOpaqueIdentifier(value.evidenceReference)) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
    }
    evidenceReference = value.evidenceReference;
  }

  return { evidenceStatus: verificationStatus, evidenceReference, quarantineReasons };
}

function normalizeEvidence(
  value: unknown,
  sourceScope: LegacyWhatsAppSourceScope,
): NormalizedEvidence {
  if (value === undefined || value === null) {
    return {
      evidenceStatus: 'missing',
      quarantineReasons: ['identity_evidence_missing'],
    };
  }
  if (!isRecord(value)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  const verificationStatus = value.verificationStatus;
  if (verificationStatus === 'ambiguous' || verificationStatus === 'unverified') {
    return normalizeNonVerifiedEvidence(value, verificationStatus, sourceScope);
  }
  if (verificationStatus !== 'verified') {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
  }

  const evidence = normalizeVerifiedBindingEvidence(value);
  const quarantineReasons: MigrationQuarantineReason[] = [];
  if (!sameSourceScope(evidence.sourceScope, sourceScope)) {
    quarantineReasons.push('identity_evidence_scope_mismatch');
  }
  if (evidence.targetLine.tenantId !== sourceScope.tenantId) {
    quarantineReasons.push('company_line_tenant_mismatch');
  }

  const phoneEvidence = evidence.phoneIdentityEvidence;
  if (
    phoneEvidence.tenantId !== evidence.targetLine.tenantId ||
    phoneEvidence.lineId !== evidence.targetLine.lineId ||
    phoneEvidence.identityGeneration !== evidence.targetLine.identityGeneration ||
    phoneEvidence.observedPhoneNumber !== evidence.targetLine.e164PhoneNumber
  ) {
    quarantineReasons.push('phone_identity_evidence_mismatch');
  }

  return {
    evidence,
    evidenceStatus: 'verified',
    evidenceReference: evidence.bindingEvidence.sourceReference,
    quarantineReasons,
  };
}

function normalizeInventoryCompleteness(value: unknown): 'complete' | 'incomplete' {
  if (value !== 'complete' && value !== 'incomplete') {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_COMPLETENESS');
  }
  return value;
}

function ledgerEntryId(sourceScope: LegacyWhatsAppSourceScope): string {
  const identity = JSON.stringify([
    'leaf-whatsapp-company-line-migration',
    ledgerVersion,
    sourceScope.tenantId,
    sourceScope.riverUserId,
    sourceScope.accountId,
    sourceScope.sourceId,
  ]);
  const digest = createHash('sha256').update(identity, 'utf8').digest('hex');
  return `wa-legacy-v${ledgerVersion}-${digest}`;
}

function createLedgerEntry(
  record: LegacyWhatsAppInventoryRecord,
): LegacyWhatsAppMigrationLedgerEntry {
  if (!isRecord(record)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY');
  }

  const sourceScope = normalizeSourceScope(record.sourceScope);
  const sourceRecordCounts = normalizeSourceRecordCounts(record.sourceRecordCounts);
  const inventoryGaps = validateLegacyWhatsAppInventoryGaps(record.inventoryGaps);
  const inventoryCompleteness = normalizeInventoryCompleteness(record.inventoryCompleteness);
  if (inventoryCompleteness === 'complete' && inventoryGaps.length > 0) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY_COMPLETENESS');
  }
  const evidence = normalizeEvidence(record.identityEvidence, sourceScope);
  const quarantineReasons = [...evidence.quarantineReasons];
  if (inventoryCompleteness !== 'complete') {
    quarantineReasons.unshift('source_inventory_incomplete');
  }

  const base = {
    ledgerVersion,
    ledgerEntryId: ledgerEntryId(sourceScope),
    sourceScope,
    sourceRecordCounts,
    inventoryGaps,
    inventoryCompleteness,
    sourceReadOnly: true as const,
    migrationWriteAuthorized: false as const,
    identityEvidenceStatus: evidence.evidenceStatus,
    ...(evidence.evidenceReference === undefined
      ? {}
      : { identityEvidenceReference: evidence.evidenceReference }),
  };

  if (quarantineReasons.length > 0 || evidence.evidenceStatus !== 'verified') {
    if (quarantineReasons.length === 0) {
      throw new LegacyWhatsAppMigrationDecisionError('INVALID_BINDING_EVIDENCE');
    }
    return {
      ...base,
      disposition: 'quarantined',
      quarantineReasons: quarantineReasons as [
        MigrationQuarantineReason,
        ...MigrationQuarantineReason[],
      ],
      ...(evidence.evidenceStatus === 'verified'
        ? { verifiedIdentityEvidence: evidence.evidence }
        : {}),
    };
  }

  return {
    ...base,
    disposition: 'eligible',
    quarantineReasons: [],
    targetLine: evidence.evidence.targetLine,
    bindingEvidence: evidence.evidence.bindingEvidence,
    phoneIdentityEvidence: evidence.evidence.phoneIdentityEvidence,
  };
}

/**
 * Creates a deterministic review ledger from identifier/count inventory only. It never reads
 * message bodies, labels, or contact JIDs. A trusted inventory adapter must authenticate and
 * scope verified evidence before supplying it; this pure contract cannot authenticate sources.
 */
export function buildLegacyWhatsAppMigrationLedger(
  records: readonly LegacyWhatsAppInventoryRecord[],
): readonly LegacyWhatsAppMigrationLedgerEntry[] {
  if (!Array.isArray(records)) {
    throw new LegacyWhatsAppMigrationDecisionError('INVALID_INVENTORY');
  }

  const entries = records.map(createLedgerEntry);
  const sourceScopes = new Set<string>();
  const ledgerIds = new Set<string>();
  for (const entry of entries) {
    const key = sourceScopeKey(entry.sourceScope);
    if (sourceScopes.has(key)) {
      throw new LegacyWhatsAppMigrationDecisionError('DUPLICATE_SOURCE_SCOPE');
    }
    sourceScopes.add(key);
    if (ledgerIds.has(entry.ledgerEntryId)) {
      throw new LegacyWhatsAppMigrationDecisionError('LEDGER_ID_COLLISION');
    }
    ledgerIds.add(entry.ledgerEntryId);
  }

  return entries.sort((left, right) => compareText(left.ledgerEntryId, right.ledgerEntryId));
}
