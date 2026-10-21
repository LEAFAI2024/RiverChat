import { compareWhatsAppCompanyLineFingerprints } from './targetComparison';
import { COMPANY_LINE_FINGERPRINT_TABLES } from './targetFingerprint';
import type { WhatsAppCompanyLineFingerprintReceipt } from './targetFingerprint';

function receipt(): WhatsAppCompanyLineFingerprintReceipt {
  return {
    version: 1,
    scopeSha256: 'a'.repeat(64),
    tables: COMPANY_LINE_FINGERPRINT_TABLES.map((table) => ({
      table,
      status: 'counted',
      count: '0',
      sha256: 'b'.repeat(64),
    })),
    knownTablesComplete: true,
    inventoryComplete: false,
    migrationEquivalenceVerified: false,
    migrationWriteAuthorized: false,
  };
}

describe('company-line generation fingerprint comparison', () => {
  test('compares exactly the seven known target tables without authorizing migration', () => {
    expect(compareWhatsAppCompanyLineFingerprints(receipt(), receipt())).toEqual({
      scopeSha256: 'a'.repeat(64),
      knownTableComparisonComplete: true,
      knownTablesUnchanged: true,
      changedTables: [],
      unverifiedTables: [],
      inventoryComplete: false,
      migrationEquivalenceVerified: false,
      migrationWriteAuthorized: false,
    });
  });

  test('detects content changes at the same count and reports schema gaps', () => {
    const base = receipt();
    const changed = {
      ...base,
      tables: base.tables.map((table) =>
        table.table === 'messages' ? { ...table, sha256: 'c'.repeat(64) } : table,
      ),
    };
    expect(compareWhatsAppCompanyLineFingerprints(base, changed).changedTables).toEqual([
      'messages',
    ]);
    const gap = {
      ...base,
      tables: base.tables.map((table) =>
        table.table === 'contacts'
          ? { table: 'contacts', status: 'schema_gap' as const, count: null, sha256: null }
          : table,
      ),
      knownTablesComplete: false,
    };
    expect(compareWhatsAppCompanyLineFingerprints(gap, base)).toMatchObject({
      knownTableComparisonComplete: false,
      knownTablesUnchanged: false,
      unverifiedTables: ['contacts'],
    });
  });

  test('rejects a different line/generation scope', () => {
    expect(() =>
      compareWhatsAppCompanyLineFingerprints(receipt(), {
        ...receipt(),
        scopeSha256: 'c'.repeat(64),
      }),
    ).toThrow('COMPANY_LINE_FINGERPRINT_SCOPE_MISMATCH');
  });

  test('rejects missing, duplicate, malformed and contradictory table receipts', () => {
    const base = receipt();
    const invalid: WhatsAppCompanyLineFingerprintReceipt[] = [
      { ...base, tables: base.tables.slice(1) },
      { ...base, tables: [...base.tables.slice(0, -1), base.tables[0]] },
      { ...base, knownTablesComplete: false },
      { ...base, tables: [{ ...base.tables[0], count: '00' }, ...base.tables.slice(1)] },
      { ...base, tables: [{ ...base.tables[0], sha256: 'bad' }, ...base.tables.slice(1)] },
      {
        ...base,
        tables: [
          { ...base.tables[0], status: 'schema_gap', count: null, sha256: null },
          ...base.tables.slice(1),
        ],
      },
    ];
    for (const item of invalid) {
      expect(() => compareWhatsAppCompanyLineFingerprints(item, base)).toThrow(
        'COMPANY_LINE_FINGERPRINT_RECEIPT_INVALID',
      );
    }
  });
});
