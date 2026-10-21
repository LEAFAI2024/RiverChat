import { compareWhatsAppLegacyFingerprints } from './comparison';
import { LEGACY_WHATSAPP_FINGERPRINT_TABLES } from './fingerprints';
import type { WhatsAppLegacyFingerprintReceipt } from './fingerprints';

const scopeSha256 = 'a'.repeat(64);
const tableSha256 = 'b'.repeat(64);

function receipt(): WhatsAppLegacyFingerprintReceipt {
  return {
    version: 1,
    scopeSha256,
    tables: LEGACY_WHATSAPP_FINGERPRINT_TABLES.map((table) => ({
      table,
      status: 'counted',
      count: '0',
      sha256: tableSha256,
    })),
    knownTablesComplete: true,
    inventoryComplete: false,
    migrationWriteAuthorized: false,
  };
}

describe('legacy source fingerprint comparison', () => {
  test('proves only the nine known original-source tables unchanged', () => {
    const result = compareWhatsAppLegacyFingerprints(receipt(), receipt());
    expect(result).toEqual({
      scopeSha256,
      knownTableComparisonComplete: true,
      knownTablesUnchanged: true,
      changedTables: [],
      unverifiedTables: [],
      inventoryComplete: false,
      migrationEquivalenceVerified: false,
      migrationWriteAuthorized: false,
    });
  });

  test('detects a hash change even with the same count', () => {
    const after = receipt();
    const tables = after.tables.map((table) =>
      table.table === 'messages' ? { ...table, sha256: 'c'.repeat(64) } : table,
    );
    const result = compareWhatsAppLegacyFingerprints(receipt(), { ...after, tables });
    expect(result.knownTablesUnchanged).toBe(false);
    expect(result.changedTables).toEqual(['messages']);
  });

  test('detects a count change and accepts receipts with different table order', () => {
    const after = receipt();
    const tables = after.tables.map((table) =>
      table.table === 'chats' ? { ...table, count: '1' } : table,
    );
    const result = compareWhatsAppLegacyFingerprints(receipt(), {
      ...after,
      tables: tables.reverse(),
    });
    expect(result.knownTableComparisonComplete).toBe(true);
    expect(result.knownTablesUnchanged).toBe(false);
    expect(result.changedTables).toEqual(['chats']);
  });

  test('a schema gap prevents a clean comparison without inventing zero', () => {
    const before = receipt();
    const tables = before.tables.map((table) =>
      table.table === 'uploads'
        ? { table: 'uploads', status: 'schema_gap' as const, count: null, sha256: null }
        : table,
    );
    const result = compareWhatsAppLegacyFingerprints(
      { ...before, tables, knownTablesComplete: false },
      receipt(),
    );
    expect(result).toMatchObject({
      knownTableComparisonComplete: false,
      knownTablesUnchanged: false,
      unverifiedTables: ['uploads'],
      migrationWriteAuthorized: false,
    });
  });

  test('rejects mismatched scopes and malformed or contradictory receipts', () => {
    expect(() =>
      compareWhatsAppLegacyFingerprints(receipt(), {
        ...receipt(),
        scopeSha256: 'c'.repeat(64),
      }),
    ).toThrow('LEGACY_FINGERPRINT_SCOPE_MISMATCH');
    const valid = receipt();
    const malformed: WhatsAppLegacyFingerprintReceipt[] = [
      { ...valid, tables: valid.tables.slice(1) },
      { ...valid, tables: [...valid.tables.slice(0, -1), valid.tables[0]] },
      { ...valid, knownTablesComplete: false },
      { ...valid, tables: [{ ...valid.tables[0], count: '00' }, ...valid.tables.slice(1)] },
      { ...valid, tables: [{ ...valid.tables[0], sha256: 'invalid' }, ...valid.tables.slice(1)] },
      {
        ...valid,
        tables: [
          { ...valid.tables[0], status: 'schema_gap', count: null, sha256: null },
          ...valid.tables.slice(1),
        ],
      },
    ];
    for (const item of malformed) {
      expect(() => compareWhatsAppLegacyFingerprints(item, valid)).toThrow(
        'LEGACY_FINGERPRINT_RECEIPT_INVALID',
      );
    }
  });
});
