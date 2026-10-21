import type {
  WhatsAppLegacyFingerprintReceipt,
  WhatsAppLegacyTableFingerprint,
} from './fingerprints';
import { LEGACY_WHATSAPP_FINGERPRINT_TABLES } from './fingerprints';

export interface WhatsAppLegacyFingerprintComparison {
  readonly scopeSha256: string;
  readonly knownTableComparisonComplete: boolean;
  readonly knownTablesUnchanged: boolean;
  readonly changedTables: readonly string[];
  readonly unverifiedTables: readonly string[];
  readonly inventoryComplete: false;
  readonly migrationEquivalenceVerified: false;
  readonly migrationWriteAuthorized: false;
}

const sha256Pattern = /^[a-f0-9]{64}$/;
const countPattern = /^(0|[1-9][0-9]*)$/;
const knownTables = new Set<string>(LEGACY_WHATSAPP_FINGERPRINT_TABLES);

function validateReceipt(
  receipt: WhatsAppLegacyFingerprintReceipt,
): Map<string, WhatsAppLegacyTableFingerprint> {
  if (
    !receipt ||
    receipt.version !== 1 ||
    typeof receipt.scopeSha256 !== 'string' ||
    !sha256Pattern.test(receipt.scopeSha256) ||
    receipt.inventoryComplete !== false ||
    receipt.migrationWriteAuthorized !== false ||
    typeof receipt.knownTablesComplete !== 'boolean' ||
    !Array.isArray(receipt.tables) ||
    receipt.tables.length !== knownTables.size
  ) {
    throw new Error('LEGACY_FINGERPRINT_RECEIPT_INVALID');
  }

  const tables = new Map<string, WhatsAppLegacyTableFingerprint>();
  for (const table of receipt.tables) {
    if (
      !table ||
      typeof table.table !== 'string' ||
      !knownTables.has(table.table) ||
      tables.has(table.table) ||
      !(
        (table.status === 'counted' &&
          typeof table.count === 'string' &&
          countPattern.test(table.count) &&
          typeof table.sha256 === 'string' &&
          sha256Pattern.test(table.sha256)) ||
        (table.status === 'schema_gap' && table.count === null && table.sha256 === null)
      )
    ) {
      throw new Error('LEGACY_FINGERPRINT_RECEIPT_INVALID');
    }
    tables.set(table.table, table);
  }
  if (
    receipt.knownTablesComplete !==
    [...tables.values()].every((table) => table.status === 'counted')
  ) {
    throw new Error('LEGACY_FINGERPRINT_RECEIPT_INVALID');
  }
  return tables;
}

/** Compare two receipts for the same original source; this never proves target migration equivalence. */
export function compareWhatsAppLegacyFingerprints(
  before: WhatsAppLegacyFingerprintReceipt,
  after: WhatsAppLegacyFingerprintReceipt,
): WhatsAppLegacyFingerprintComparison {
  const original = validateReceipt(before);
  const current = validateReceipt(after);
  if (before.scopeSha256 !== after.scopeSha256) {
    throw new Error('LEGACY_FINGERPRINT_SCOPE_MISMATCH');
  }

  const changedTables: string[] = [];
  const unverifiedTables: string[] = [];
  for (const table of LEGACY_WHATSAPP_FINGERPRINT_TABLES) {
    const previous = original.get(table);
    const next = current.get(table);
    if (!previous || !next) throw new Error('LEGACY_FINGERPRINT_RECEIPT_INVALID');
    if (previous.status !== 'counted' || next.status !== 'counted') {
      unverifiedTables.push(table);
      continue;
    }
    if (previous.count !== next.count || previous.sha256 !== next.sha256) {
      changedTables.push(table);
    }
  }
  const knownTableComparisonComplete = unverifiedTables.length === 0;
  return {
    scopeSha256: before.scopeSha256,
    knownTableComparisonComplete,
    knownTablesUnchanged: knownTableComparisonComplete && changedTables.length === 0,
    changedTables,
    unverifiedTables,
    inventoryComplete: false,
    migrationEquivalenceVerified: false,
    migrationWriteAuthorized: false,
  };
}
