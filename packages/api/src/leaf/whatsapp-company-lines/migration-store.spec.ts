import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import {
  assertLegacyWhatsAppSourceWritable,
  listLegacyWhatsAppMigrationLedgerSnapshots,
  persistLegacyWhatsAppMigrationLedgerSnapshot,
} from './migration-store';
import { buildLegacyWhatsAppMigrationLedger } from './migration';

const sourceScope = {
  tenantId: 'tenant-a',
  riverUserId: 'former-user',
  accountId: '00000000-0000-4000-8000-000000000021',
  sourceId: 'legacy-source-a',
};

function makePool(options?: {
  duplicate?: boolean;
  conflictingDuplicate?: boolean;
  failQuarantine?: boolean;
}) {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let released = 0;
  const client: PostgresClient = {
    query: async <Row extends object = object>(sql: string, values?: unknown[]) => {
      statements.push({ sql, values });
      if (sql.includes('INSERT INTO leaf_whatsapp_company.legacy_migration_ledger')) {
        const rowCount = options?.duplicate ? 0 : 1;
        return { rows: [], rowCount } as PostgresQueryResult<Row>;
      }
      if (sql.includes('SELECT snapshot_id')) {
        const rows = options?.duplicate
          ? [
              {
                snapshot_id: values?.[0] as string,
                payload_matches: options.conflictingDuplicate !== true,
              },
            ]
          : [];
        return { rows: rows as Row[], rowCount: rows.length };
      }
      if (
        options?.failQuarantine &&
        sql.includes('INSERT INTO leaf_whatsapp_company.legacy_migration_quarantine')
      ) {
        throw new Error('test quarantine insert failure');
      }
      return { rows: [], rowCount: 1 } as PostgresQueryResult<Row>;
    },
    release: () => {
      released += 1;
    },
  };
  const pool: PostgresPool = { connect: async () => client };
  return { pool, statements, released: () => released };
}

const [quarantined] = buildLegacyWhatsAppMigrationLedger([
  {
    sourceScope,
    sourceRecordCounts: [
      { recordKind: 'messages', recordCount: 12 },
      { recordKind: 'chats', recordCount: 2 },
    ],
    inventoryGaps: [
      {
        source: 'leaf_whatsapp.manual_sends',
        reason: 'scope_columns_missing',
        missingColumns: ['account_id', 'river_user_id'],
      },
      { source: 'provider_contacts', reason: 'external_store_not_inventoried' },
    ],
    inventoryCompleteness: 'incomplete',
  },
]);

const [eligible] = buildLegacyWhatsAppMigrationLedger([
  {
    sourceScope,
    sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
    inventoryCompleteness: 'complete',
    identityEvidence: {
      verificationStatus: 'verified',
      sourceScope,
      targetLine: {
        tenantId: 'tenant-a',
        lineId: '00000000-0000-4000-8000-000000000031',
        identityGeneration: 1,
        e164PhoneNumber: '+60123456789',
      },
      phoneIdentityEvidence: {
        verificationStatus: 'verified',
        tenantId: 'tenant-a',
        lineId: '00000000-0000-4000-8000-000000000031',
        identityGeneration: 1,
        providerAccountReference: 'provider-account-a',
        observedPhoneNumber: '+60123456789',
        observedAt: '2026-10-10T10:00:00.000Z',
        sourceKind: 'provider_auth_status',
        sourceReference: 'observation-a',
        verifiedAt: '2026-10-10T10:01:00.000Z',
        verifiedByUserId: 'admin-a',
        verificationReference: 'approval-a',
      },
      bindingEvidence: {
        sourceKind: 'administrator_confirmation',
        sourceReference: 'binding-a',
        verifiedAt: '2026-10-10T10:02:00.000Z',
      },
    },
  },
]);

const [verifiedQuarantine] = buildLegacyWhatsAppMigrationLedger([
  {
    sourceScope,
    sourceRecordCounts: [{ recordKind: 'messages', recordCount: 12 }],
    inventoryCompleteness: 'incomplete',
    identityEvidence: {
      verificationStatus: 'verified',
      sourceScope,
      targetLine: {
        tenantId: 'tenant-a',
        lineId: '00000000-0000-4000-8000-000000000031',
        identityGeneration: 1,
        e164PhoneNumber: '+60123456789',
      },
      phoneIdentityEvidence: {
        verificationStatus: 'verified',
        tenantId: 'tenant-a',
        lineId: '00000000-0000-4000-8000-000000000031',
        identityGeneration: 1,
        providerAccountReference: 'provider-account-a',
        observedPhoneNumber: '+60123456789',
        observedAt: '2026-10-10T10:00:00.000Z',
        sourceKind: 'provider_auth_status',
        sourceReference: 'observation-a',
        verifiedAt: '2026-10-10T10:01:00.000Z',
        verifiedByUserId: 'admin-a',
        verificationReference: 'approval-a',
      },
      bindingEvidence: {
        sourceKind: 'administrator_confirmation',
        sourceReference: 'binding-a',
        verifiedAt: '2026-10-10T10:02:00.000Z',
      },
    },
  },
]);

describe('company-line migration ledger persistence', () => {
  test('any inventoried legacy source is read-only while an unreviewed source stays writable', async () => {
    const query = jest.fn(async (_sql: string, _values?: unknown[]) => ({
      rows: [] as {
        disposition: string;
        source_read_only: boolean;
        migration_write_authorized: boolean;
        review_state: string | null;
      }[],
      rowCount: 0,
    }));
    const client = { query } as unknown as PostgresClient;

    await expect(assertLegacyWhatsAppSourceWritable(client, sourceScope)).resolves.toBeUndefined();
    expect(query.mock.calls[0][1]).toEqual([
      sourceScope.tenantId,
      sourceScope.riverUserId,
      sourceScope.accountId,
    ]);

    query.mockResolvedValueOnce({
      rows: [
        {
          disposition: 'eligible',
          source_read_only: true,
          migration_write_authorized: false,
          review_state: null,
        },
      ],
      rowCount: 1,
    });
    await expect(assertLegacyWhatsAppSourceWritable(client, sourceScope)).rejects.toMatchObject({
      code: 'WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY',
    });

    query.mockResolvedValueOnce({
      rows: [
        {
          disposition: 'quarantined',
          source_read_only: true,
          migration_write_authorized: false,
          review_state: 'read_only',
        },
      ],
      rowCount: 1,
    });
    await expect(assertLegacyWhatsAppSourceWritable(client, sourceScope)).rejects.toMatchObject({
      code: 'WHATSAPP_ACCOUNT_QUARANTINED',
    });
  });

  test('fails closed when quarantine metadata is inconsistent or the account scope is invalid', async () => {
    const query = jest.fn(async () => ({
      rows: [
        {
          disposition: 'quarantined',
          source_read_only: false,
          migration_write_authorized: false,
          review_state: 'read_only',
        },
      ],
      rowCount: 1,
    }));
    const client = { query } as unknown as PostgresClient;
    await expect(assertLegacyWhatsAppSourceWritable(client, sourceScope)).rejects.toThrow(
      'DATABASE_RECORD_INVALID',
    );
    await expect(
      assertLegacyWhatsAppSourceWritable(client, { ...sourceScope, accountId: 'bad-id' }),
    ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('lists bounded tenant-scoped review metadata and validates quarantine state', async () => {
    const row = {
      snapshot_id: 'a'.repeat(64),
      ledger_entry_id: 'ledger-entry',
      source_tenant_id: 'tenant-a',
      source_river_user_id: 'former-user',
      source_account_id: sourceScope.accountId,
      source_id: sourceScope.sourceId,
      source_record_counts: [{ recordKind: 'messages', recordCount: 12 }],
      inventory_gaps: [
        {
          source: 'leaf_whatsapp.manual_sends',
          reason: 'scope_columns_missing',
          missingColumns: ['account_id', 'river_user_id'],
        },
        { source: 'provider_contacts', reason: 'external_store_not_inventoried' },
      ],
      inventory_completeness: 'incomplete',
      disposition: 'quarantined',
      quarantine_reasons: ['source_inventory_incomplete'],
      identity_evidence_status: 'missing',
      source_read_only: true,
      migration_write_authorized: false,
      review_state: 'read_only',
      inventoried_by_user_id: 'admin-a',
      observed_at: '2026-10-11T12:00:00.000Z',
    };
    let released = 0;
    const pool: PostgresPool = {
      connect: async () => ({
        query: async <Row extends object = object>(sql: string, values?: unknown[]) => {
          expect(sql).toContain('WHERE ledger.source_tenant_id=$1');
          expect(sql).toContain('LIMIT 200');
          expect(values).toEqual(['tenant-a']);
          return { rows: [row] as Row[], rowCount: 1 };
        },
        release: () => {
          released += 1;
        },
      }),
    };

    const result = await listLegacyWhatsAppMigrationLedgerSnapshots(pool, 'tenant-a');

    expect(result).toEqual([
      {
        snapshotId: row.snapshot_id,
        ledgerEntryId: row.ledger_entry_id,
        sourceScope,
        sourceRecordCounts: row.source_record_counts,
        inventoryGaps: row.inventory_gaps,
        inventoryCompleteness: 'incomplete',
        disposition: 'quarantined',
        quarantineReasons: ['source_inventory_incomplete'],
        identityEvidenceStatus: 'missing',
        sourceReadOnly: true,
        migrationWriteAuthorized: false,
        reviewState: 'read_only',
        inventoriedByUserId: 'admin-a',
        observedAt: row.observed_at,
      },
    ]);
    expect(released).toBe(1);
  });

  it('fails closed when a ledger row lacks its quarantine review marker', async () => {
    const pool: PostgresPool = {
      connect: async () => ({
        query: async <Row extends object = object>() => ({
          rows: [
            {
              snapshot_id: 'a'.repeat(64),
              ledger_entry_id: 'ledger-entry',
              source_tenant_id: 'tenant-a',
              source_river_user_id: 'former-user',
              source_account_id: sourceScope.accountId,
              source_id: sourceScope.sourceId,
              source_record_counts: [{ recordKind: 'messages', recordCount: 12 }],
              inventory_gaps: [],
              inventory_completeness: 'incomplete',
              disposition: 'quarantined',
              quarantine_reasons: ['source_inventory_incomplete'],
              identity_evidence_status: 'missing',
              source_read_only: true,
              migration_write_authorized: false,
              review_state: null,
              inventoried_by_user_id: 'admin-a',
              observed_at: '2026-10-11T12:00:00.000Z',
            },
          ] as Row[],
          rowCount: 1,
        }),
        release: () => undefined,
      }),
    };

    await expect(listLegacyWhatsAppMigrationLedgerSnapshots(pool, 'tenant-a')).rejects.toThrow(
      'DATABASE_RECORD_INVALID',
    );
  });

  it('appends a read-only quarantine snapshot and its review marker atomically', async () => {
    const { pool, statements, released } = makePool();
    const result = await persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
      entry: quarantined!,
      inventoriedByUserId: 'admin-a',
      observedAt: '2026-10-11T12:00:00.000Z',
    });
    expect(result.disposition).toBe('quarantined');
    expect(result.inserted).toBe(true);
    expect(statements.map(({ sql }) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('INSERT INTO leaf_whatsapp_company.legacy_migration_ledger'),
      expect.stringContaining('INSERT INTO leaf_whatsapp_company.legacy_migration_quarantine'),
      'COMMIT',
    ]);
    const insertValues = statements[1]?.values;
    expect(statements[1]?.sql).toContain('true,false');
    expect(insertValues?.[18]).toBe('admin-a');
    expect(insertValues?.[7]).toContain('messages');
    expect(JSON.parse(insertValues?.[20] as string)).toEqual(quarantined?.inventoryGaps);
    expect(released()).toBe(1);
  });

  it('persists verified identity proof for incomplete inventory without authorizing migration', async () => {
    const { pool, statements } = makePool();
    const result = await persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
      entry: verifiedQuarantine!,
      inventoriedByUserId: 'admin-a',
      observedAt: '2026-10-11T12:00:00.000Z',
    });

    expect(result.disposition).toBe('quarantined');
    const insert = statements[1];
    const values = insert?.values;
    expect(insert?.sql).toContain('verified_identity_evidence');
    expect(insert?.sql).toContain('true,false');
    expect(values?.[11]).toBe('verified');
    expect(values?.[12]).toBe('binding-a');
    expect(JSON.parse(values?.[13] as string)).toEqual(
      verifiedQuarantine?.disposition === 'quarantined'
        ? verifiedQuarantine.verifiedIdentityEvidence
        : undefined,
    );
    expect(values?.slice(14, 18)).toEqual([null, null, null, null]);
    expect(values?.[18]).toBe('admin-a');
    expect(values?.[19]).toBe('2026-10-11T12:00:00.000Z');
  });

  it('freezes validated ledger values before awaiting a database connection', async () => {
    const { pool, statements, released } = makePool();
    const mutableEntry = { ...verifiedQuarantine! };
    const delayedMutationPool: PostgresPool = {
      connect: async () => {
        Object.assign(mutableEntry, { verifiedIdentityEvidence: undefined });
        return pool.connect();
      },
    };

    const result = await persistLegacyWhatsAppMigrationLedgerSnapshot(delayedMutationPool, {
      entry: mutableEntry,
      inventoriedByUserId: 'admin-a',
      observedAt: '2026-10-11T12:00:00.000Z',
    });

    expect(result.disposition).toBe('quarantined');
    expect(statements[1]?.values?.[11]).toBe('verified');
    expect(JSON.parse(statements[1]?.values?.[13] as string)).toEqual(
      verifiedQuarantine?.disposition === 'quarantined'
        ? verifiedQuarantine.verifiedIdentityEvidence
        : undefined,
    );
    expect(released()).toBe(1);
  });

  it('is idempotent for the same source counts and inventory timestamp', async () => {
    const { pool, statements, released } = makePool({ duplicate: true });
    const result = await persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
      entry: quarantined!,
      inventoriedByUserId: 'admin-a',
      observedAt: '2026-10-11T12:00:00.000Z',
    });
    expect(result.inserted).toBe(false);
    expect(statements.some(({ sql }) => sql.includes('SELECT snapshot_id'))).toBe(true);
    expect(statements.some(({ sql }) => sql.includes('legacy_migration_quarantine'))).toBe(true);
    expect(released()).toBe(1);
  });

  it('stores complete verified proof for an eligible line binding', async () => {
    const { pool, statements } = makePool();
    const result = await persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
      entry: eligible!,
      inventoriedByUserId: 'admin-a',
      observedAt: '2026-10-11T12:00:00.000Z',
    });

    expect(result.disposition).toBe('eligible');
    expect(JSON.parse(statements[1]?.values?.[13] as string)).toEqual({
      verificationStatus: 'verified',
      sourceScope,
      targetLine: {
        tenantId: 'tenant-a',
        lineId: '00000000-0000-4000-8000-000000000031',
        identityGeneration: 1,
        e164PhoneNumber: '+60123456789',
      },
      phoneIdentityEvidence:
        eligible?.disposition === 'eligible' ? eligible.phoneIdentityEvidence : undefined,
      bindingEvidence: {
        sourceKind: 'administrator_confirmation',
        sourceReference: 'binding-a',
        verifiedAt: '2026-10-10T10:02:00.000Z',
      },
    });
  });

  it('changes the snapshot digest when persisted identity or inventory evidence changes', async () => {
    if (eligible?.disposition !== 'eligible') {
      throw new Error('expected an eligible identity-evidence entry');
    }
    const mutations = [
      {
        ...eligible,
        phoneIdentityEvidence: {
          ...eligible.phoneIdentityEvidence,
          providerAccountReference: 'provider-account-b',
        },
      },
      {
        ...eligible,
        phoneIdentityEvidence: {
          ...eligible.phoneIdentityEvidence,
          observedAt: '2026-10-10T10:00:30.000Z',
        },
      },
      {
        ...eligible,
        phoneIdentityEvidence: {
          ...eligible.phoneIdentityEvidence,
          verifiedByUserId: 'admin-b',
        },
      },
      {
        ...eligible,
        bindingEvidence: {
          ...eligible.bindingEvidence,
          verifiedAt: '2026-10-10T10:02:30.000Z',
        },
      },
      {
        ...verifiedQuarantine!,
        inventoryGaps: [
          { source: 'provider_media', reason: 'external_store_not_inventoried' as const },
        ],
      },
    ];
    const snapshots = await Promise.all(
      [eligible, ...mutations].map((entry) =>
        persistLegacyWhatsAppMigrationLedgerSnapshot(makePool().pool, {
          entry,
          inventoriedByUserId: 'admin-a',
          observedAt: '2026-10-11T12:00:00.000Z',
        }),
      ),
    );

    expect(new Set(snapshots.map(({ snapshotId }) => snapshotId)).size).toBe(snapshots.length);
  });

  it('rejects an idempotency conflict when the stored ledger payload differs', async () => {
    const { pool, statements } = makePool({ duplicate: true, conflictingDuplicate: true });

    await expect(
      persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
        entry: eligible!,
        inventoriedByUserId: 'admin-a',
        observedAt: '2026-10-11T12:00:00.000Z',
      }),
    ).rejects.toThrow('MIGRATION_LEDGER_CONFLICT');
    expect(statements.some(({ sql }) => sql.includes('payload_matches'))).toBe(true);
    expect(statements[statements.length - 1]?.sql).toBe('ROLLBACK');
  });

  it('revalidates eligible identity mapping before persistence', async () => {
    const { pool, statements } = makePool();
    const tampered = {
      ...eligible!,
      phoneIdentityEvidence: {
        ...eligible!.phoneIdentityEvidence,
        observedPhoneNumber: '+60111111111',
      },
    } as typeof eligible;
    await expect(
      persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
        entry: tampered!,
        inventoriedByUserId: 'admin-a',
        observedAt: '2026-10-11T12:00:00.000Z',
      }),
    ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    expect(statements).toHaveLength(0);
  });

  it('rejects tampered quarantine reasons before recording an audit snapshot', async () => {
    const { pool, statements } = makePool();
    const tampered = {
      ...quarantined!,
      quarantineReasons: ['identity_evidence_unverified'],
    } as typeof quarantined;

    await expect(
      persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
        entry: tampered!,
        inventoriedByUserId: 'admin-a',
        observedAt: '2026-10-11T12:00:00.000Z',
      }),
    ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    expect(statements).toHaveLength(0);
  });

  it('rejects non-canonical inventory count or gap ordering before recording a snapshot', async () => {
    const { pool, statements } = makePool();
    const tamperedEntries = [
      { ...quarantined!, inventoryGaps: [...quarantined!.inventoryGaps].reverse() },
      { ...quarantined!, sourceRecordCounts: [...quarantined!.sourceRecordCounts].reverse() },
    ] as (typeof quarantined)[];

    for (const entry of tamperedEntries) {
      await expect(
        persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
          entry: entry!,
          inventoriedByUserId: 'admin-a',
          observedAt: '2026-10-11T12:00:00.000Z',
        }),
      ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    }
    expect(statements).toHaveLength(0);
  });

  it('rejects tampered verified quarantine evidence before recording an audit snapshot', async () => {
    const { pool, statements } = makePool();
    if (verifiedQuarantine?.disposition !== 'quarantined') {
      throw new Error('expected verified incomplete-inventory quarantine');
    }
    const tampered = {
      ...verifiedQuarantine,
      verifiedIdentityEvidence: {
        ...verifiedQuarantine.verifiedIdentityEvidence!,
        phoneIdentityEvidence: {
          ...verifiedQuarantine.verifiedIdentityEvidence!.phoneIdentityEvidence,
          observedPhoneNumber: '+60111111111',
        },
      },
    };

    await expect(
      persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
        entry: tampered,
        inventoriedByUserId: 'admin-a',
        observedAt: '2026-10-11T12:00:00.000Z',
      }),
    ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    expect(statements).toHaveLength(0);
  });

  it('rejects verified quarantine evidence whose reference or verification status was altered', async () => {
    const { pool, statements } = makePool();
    if (verifiedQuarantine?.disposition !== 'quarantined') {
      throw new Error('expected verified incomplete-inventory quarantine');
    }
    const alteredReference = {
      ...verifiedQuarantine,
      identityEvidenceReference: 'different-proof',
    };
    const alteredStatus = {
      ...verifiedQuarantine,
      identityEvidenceStatus: 'unverified' as const,
    };

    for (const entry of [alteredReference, alteredStatus]) {
      await expect(
        persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
          entry,
          inventoriedByUserId: 'admin-a',
          observedAt: '2026-10-11T12:00:00.000Z',
        }),
      ).rejects.toThrow('MIGRATION_LEDGER_INVALID');
    }
    expect(statements).toHaveLength(0);
  });

  it('rolls back if the quarantine marker cannot be recorded', async () => {
    const { pool, statements, released } = makePool({ failQuarantine: true });
    await expect(
      persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
        entry: quarantined!,
        inventoriedByUserId: 'admin-a',
        observedAt: '2026-10-11T12:00:00.000Z',
      }),
    ).rejects.toThrow('test quarantine insert failure');
    expect(statements[statements.length - 1]?.sql).toBe('ROLLBACK');
    expect(released()).toBe(1);
  });
});
