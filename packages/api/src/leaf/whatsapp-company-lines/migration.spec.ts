import type { VerifiedPhoneIdentityEvidence } from './types';
import {
  buildLegacyWhatsAppMigrationLedger,
  LegacyWhatsAppMigrationDecisionError,
  type LegacyWhatsAppBindingEvidence,
  type LegacyWhatsAppInventoryRecord,
  type LegacyWhatsAppSourceScope,
  type VerifiedLegacyWhatsAppBindingEvidence,
} from './migration';

const sourceScope: LegacyWhatsAppSourceScope = {
  tenantId: 'tenant-acme',
  riverUserId: 'river-user-42',
  accountId: '50112233-4455-6677-8899-aabbccddeeff',
  sourceId: 'source-account-row-7',
};

const phoneIdentityEvidence: VerifiedPhoneIdentityEvidence = {
  verificationStatus: 'verified',
  tenantId: sourceScope.tenantId,
  lineId: '60112233-4455-6677-8899-aabbccddeeff',
  identityGeneration: 2,
  providerAccountReference: 'provider-account-ref-9',
  observedPhoneNumber: '+60123456789',
  observedAt: '2026-10-12T03:59:00.000Z',
  sourceKind: 'provider-pairing',
  sourceReference: 'provider-observation-11',
  verifiedAt: '2026-10-12T04:00:00.000Z',
  verifiedByUserId: 'admin-user-8',
  verificationReference: 'verification-record-11',
};

function verifiedBindingEvidence(
  scope: LegacyWhatsAppSourceScope = sourceScope,
): VerifiedLegacyWhatsAppBindingEvidence {
  return {
    verificationStatus: 'verified',
    sourceScope: { ...scope },
    targetLine: {
      tenantId: sourceScope.tenantId,
      lineId: phoneIdentityEvidence.lineId,
      identityGeneration: phoneIdentityEvidence.identityGeneration,
      e164PhoneNumber: phoneIdentityEvidence.observedPhoneNumber,
    },
    phoneIdentityEvidence: { ...phoneIdentityEvidence },
    bindingEvidence: {
      sourceKind: 'admin-verified-inventory-link',
      sourceReference: 'verified-binding-17',
      verifiedAt: '2026-10-12T04:01:00.000Z',
    },
  };
}

function inventoryRecord(
  overrides: Partial<LegacyWhatsAppInventoryRecord> = {},
): LegacyWhatsAppInventoryRecord {
  return {
    sourceScope: { ...sourceScope },
    sourceRecordCounts: [
      { recordKind: 'messages', recordCount: 23 },
      { recordKind: 'chats', recordCount: 4 },
      { recordKind: 'attachments', recordCount: 2 },
    ],
    inventoryCompleteness: 'complete',
    identityEvidence: verifiedBindingEvidence(),
    ...overrides,
  };
}

function expectDecisionError(
  callback: () => unknown,
  code: LegacyWhatsAppMigrationDecisionError['code'],
): void {
  expect(callback).toThrow(
    expect.objectContaining({
      name: 'LegacyWhatsAppMigrationDecisionError',
      code,
    }),
  );
}

describe('buildLegacyWhatsAppMigrationLedger', () => {
  it('creates an eligible mapping only from exact, verified, same-tenant scoped evidence', () => {
    const [entry] = buildLegacyWhatsAppMigrationLedger([inventoryRecord()]);

    expect(entry).toMatchObject({
      disposition: 'eligible',
      quarantineReasons: [],
      sourceScope,
      sourceRecordCounts: [
        { recordKind: 'attachments', recordCount: 2 },
        { recordKind: 'chats', recordCount: 4 },
        { recordKind: 'messages', recordCount: 23 },
      ],
      targetLine: {
        tenantId: sourceScope.tenantId,
        lineId: phoneIdentityEvidence.lineId,
        identityGeneration: phoneIdentityEvidence.identityGeneration,
        e164PhoneNumber: phoneIdentityEvidence.observedPhoneNumber,
      },
      identityEvidenceStatus: 'verified',
      identityEvidenceReference: 'verified-binding-17',
      phoneIdentityEvidence,
      sourceReadOnly: true,
      migrationWriteAuthorized: false,
    });
    expect(entry.ledgerEntryId).toMatch(/^wa-legacy-v1-[\da-f]{64}$/);
  });

  it.each([
    [undefined, 'identity_evidence_missing'],
    [null, 'identity_evidence_missing'],
    [{ verificationStatus: 'ambiguous' }, 'identity_evidence_ambiguous'],
    [{ verificationStatus: 'unverified' }, 'identity_evidence_unverified'],
  ] as const)(
    'quarantines missing or non-verified identity evidence with an explicit reason',
    (identityEvidence, reason) => {
      const [entry] = buildLegacyWhatsAppMigrationLedger([inventoryRecord({ identityEvidence })]);

      expect(entry.disposition).toBe('quarantined');
      expect(entry.quarantineReasons).toContain(reason);
      expect(entry.sourceReadOnly).toBe(true);
      expect(entry.migrationWriteAuthorized).toBe(false);
      expect('targetLine' in entry).toBe(false);
    },
  );

  it('quarantines unscoped and mismatched evidence rather than associating it by account identifiers', () => {
    const unscopedEvidence: LegacyWhatsAppBindingEvidence = {
      verificationStatus: 'ambiguous',
      evidenceReference: 'review-queue-4',
    };
    const mismatchedEvidence = verifiedBindingEvidence({
      ...sourceScope,
      riverUserId: 'another-river-user',
    });

    const entries = buildLegacyWhatsAppMigrationLedger([
      inventoryRecord({ identityEvidence: unscopedEvidence }),
      inventoryRecord({
        sourceScope: { ...sourceScope, sourceId: 'source-account-row-8' },
        identityEvidence: mismatchedEvidence,
      }),
    ]);

    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.disposition === 'quarantined')).toBe(true);
    expect(
      entries.find((entry) => entry.identityEvidenceStatus === 'ambiguous')?.quarantineReasons,
    ).toEqual(['identity_evidence_ambiguous', 'identity_evidence_scope_missing']);
    expect(
      entries.find((entry) => entry.sourceScope.sourceId === 'source-account-row-8')
        ?.quarantineReasons,
    ).toContain('identity_evidence_scope_mismatch');
  });

  it('quarantines cross-tenant lines and mismatched phone identity evidence', () => {
    const crossTenant = verifiedBindingEvidence();
    const crossTenantEvidence: LegacyWhatsAppBindingEvidence = {
      ...crossTenant,
      targetLine: { ...crossTenant.targetLine, tenantId: 'tenant-other' },
      phoneIdentityEvidence: {
        ...crossTenant.phoneIdentityEvidence,
        tenantId: 'tenant-other',
      },
    };
    const mismatchedPhone: LegacyWhatsAppBindingEvidence = {
      ...verifiedBindingEvidence(),
      phoneIdentityEvidence: {
        ...phoneIdentityEvidence,
        observedPhoneNumber: '+60111111111',
      },
    };

    const entries = buildLegacyWhatsAppMigrationLedger([
      inventoryRecord({ identityEvidence: crossTenantEvidence }),
      inventoryRecord({
        sourceScope: { ...sourceScope, sourceId: 'source-account-row-8' },
        identityEvidence: mismatchedPhone,
      }),
    ]);

    expect(entries.every((entry) => entry.disposition === 'quarantined')).toBe(true);
    expect(
      entries.find((entry) => entry.sourceScope.sourceId === sourceScope.sourceId)
        ?.quarantineReasons,
    ).toContain('company_line_tenant_mismatch');
    expect(
      entries.find((entry) => entry.sourceScope.sourceId === 'source-account-row-8')
        ?.quarantineReasons,
    ).toContain('phone_identity_evidence_mismatch');
  });

  it('quarantines incomplete source inventories even if the identity evidence is verified', () => {
    const [entry] = buildLegacyWhatsAppMigrationLedger([
      inventoryRecord({ inventoryCompleteness: 'incomplete' }),
    ]);

    expect(entry.disposition).toBe('quarantined');
    expect(entry.quarantineReasons).toContain('source_inventory_incomplete');
    expect(entry.sourceRecordCounts).toHaveLength(3);
    expect(entry.identityEvidenceStatus).toBe('verified');
    expect(entry.identityEvidenceReference).toBe('verified-binding-17');
    if (entry.disposition !== 'quarantined') {
      throw new Error('incomplete inventory must remain quarantined');
    }
    expect(entry.verifiedIdentityEvidence).toEqual(verifiedBindingEvidence());
    expect(entry.migrationWriteAuthorized).toBe(false);
    expect('targetLine' in entry).toBe(false);
  });

  it('preserves every original source identifier without deriving the target from labels or message data', () => {
    const record = Object.defineProperty(inventoryRecord(), 'messageBody', {
      configurable: false,
      get: () => {
        throw new Error('message body must not be inspected');
      },
    });
    Object.defineProperty(record, 'accountLabel', {
      configurable: false,
      get: () => {
        throw new Error('account label must not be inspected');
      },
    });

    const [entry] = buildLegacyWhatsAppMigrationLedger([record]);

    expect(entry.sourceScope).toEqual(sourceScope);
    expect(entry.disposition).toBe('eligible');
    if (entry.disposition !== 'eligible') {
      throw new Error('verified inventory record should be eligible');
    }
    expect(entry.targetLine.lineId).toBe(phoneIdentityEvidence.lineId);
  });

  it('uses stable scope-derived ledger IDs and canonical ordering regardless of inventory order', () => {
    const secondRecord = inventoryRecord({
      sourceScope: {
        ...sourceScope,
        accountId: '60112233-4455-6677-8899-aabbccddeeff',
        sourceId: 'source-account-row-8',
      },
      sourceRecordCounts: [
        { recordKind: 'messages', recordCount: 28 },
        { recordKind: 'chats', recordCount: 6 },
      ],
    });
    const firstRun = buildLegacyWhatsAppMigrationLedger([inventoryRecord(), secondRecord]);
    const repeatedRun = buildLegacyWhatsAppMigrationLedger([inventoryRecord(), secondRecord]);
    const reversedRun = buildLegacyWhatsAppMigrationLedger([secondRecord, inventoryRecord()]);

    expect(repeatedRun).toEqual(firstRun);
    expect(reversedRun).toEqual(firstRun);
    expect(new Set(firstRun.map((entry) => entry.ledgerEntryId)).size).toBe(2);
  });

  it('keeps the ledger identity stable when inventory counts change for the same source scope', () => {
    const initial = buildLegacyWhatsAppMigrationLedger([inventoryRecord()])[0];
    const refreshed = buildLegacyWhatsAppMigrationLedger([
      inventoryRecord({
        sourceRecordCounts: [
          { recordKind: 'messages', recordCount: 24 },
          { recordKind: 'chats', recordCount: 4 },
          { recordKind: 'attachments', recordCount: 2 },
        ],
      }),
    ])[0];

    expect(refreshed?.ledgerEntryId).toBe(initial?.ledgerEntryId);
    expect(refreshed?.sourceRecordCounts).not.toEqual(initial?.sourceRecordCounts);
  });

  it('rejects duplicate source scopes instead of double-counting the same legacy account', () => {
    expect.assertions(1);
    expectDecisionError(
      () => buildLegacyWhatsAppMigrationLedger([inventoryRecord(), inventoryRecord()]),
      'DUPLICATE_SOURCE_SCOPE',
    );
  });

  it.each(['', ' bad-id ', 'bad\u0000id'])('rejects malformed source IDs: %p', (riverUserId) => {
    expect.assertions(1);
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({ sourceScope: { ...sourceScope, riverUserId } }),
        ]),
      'INVALID_SOURCE_SCOPE',
    );
  });

  it('rejects malformed source account UUIDs and evidence line IDs', () => {
    expect.assertions(2);
    const malformedLineId: LegacyWhatsAppBindingEvidence = {
      ...verifiedBindingEvidence(),
      targetLine: { ...verifiedBindingEvidence().targetLine, lineId: 'not-a-uuid' },
    };

    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({ sourceScope: { ...sourceScope, accountId: 'legacy-account-1' } }),
        ]),
      'INVALID_SOURCE_ACCOUNT_ID',
    );
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({ identityEvidence: malformedLineId }),
        ]),
      'INVALID_BINDING_EVIDENCE',
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects malformed source record counts: %p',
    (recordCount) => {
      expect.assertions(1);
      expectDecisionError(
        () =>
          buildLegacyWhatsAppMigrationLedger([
            inventoryRecord({
              sourceRecordCounts: [{ recordKind: 'messages', recordCount }],
            }),
          ]),
        'INVALID_SOURCE_RECORD_COUNTS',
      );
    },
  );

  it('rejects missing, empty, and duplicate source record count fields', () => {
    expect.assertions(2);
    expectDecisionError(
      () => buildLegacyWhatsAppMigrationLedger([inventoryRecord({ sourceRecordCounts: [] })]),
      'INVALID_SOURCE_RECORD_COUNTS',
    );
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({
            sourceRecordCounts: [
              { recordKind: 'messages', recordCount: 1 },
              { recordKind: 'messages', recordCount: 2 },
            ],
          }),
        ]),
      'DUPLICATE_SOURCE_RECORD_KIND',
    );
  });

  it('persists deterministic, validated inventory gaps and rejects ambiguous gap metadata', () => {
    const [entry] = buildLegacyWhatsAppMigrationLedger([
      inventoryRecord({
        inventoryCompleteness: 'incomplete',
        inventoryGaps: [
          { source: 'provider_media', reason: 'external_store_not_inventoried' },
          {
            source: 'leaf_whatsapp.manual_sends',
            reason: 'scope_columns_missing',
            missingColumns: ['river_user_id', 'account_id'],
          },
        ],
      }),
    ]);
    expect(entry?.inventoryGaps).toEqual([
      {
        source: 'leaf_whatsapp.manual_sends',
        reason: 'scope_columns_missing',
        missingColumns: ['account_id', 'river_user_id'],
      },
      { source: 'provider_media', reason: 'external_store_not_inventoried' },
    ]);
    expect(entry?.disposition).toBe('quarantined');
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({
            inventoryGaps: [
              { source: 'provider_media', reason: 'external_store_not_inventoried' },
              { source: 'provider_media', reason: 'external_store_not_inventoried' },
            ],
          }),
        ]),
      'INVALID_INVENTORY_GAPS',
    );
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({
            inventoryGaps: [
              {
                source: 'legacy_messages',
                reason: 'scope_columns_missing',
                missingColumns: ['message_body'],
              },
            ],
          }),
        ]),
      'INVALID_INVENTORY_GAPS',
    );
  });

  it('rejects malformed verified evidence timestamps, phone numbers, and identity generations', () => {
    expect.assertions(3);
    const invalidTimestamp: LegacyWhatsAppBindingEvidence = {
      ...verifiedBindingEvidence(),
      bindingEvidence: {
        sourceKind: 'admin-verified-inventory-link',
        sourceReference: 'verified-binding-17',
        verifiedAt: 'not-a-timestamp',
      },
    };
    const invalidPhone: LegacyWhatsAppBindingEvidence = {
      ...verifiedBindingEvidence(),
      targetLine: { ...verifiedBindingEvidence().targetLine, e164PhoneNumber: '60123456789' },
    };
    const invalidGeneration: LegacyWhatsAppBindingEvidence = {
      ...verifiedBindingEvidence(),
      targetLine: { ...verifiedBindingEvidence().targetLine, identityGeneration: 0 },
    };

    for (const identityEvidence of [invalidTimestamp, invalidPhone, invalidGeneration]) {
      expectDecisionError(
        () => buildLegacyWhatsAppMigrationLedger([inventoryRecord({ identityEvidence })]),
        'INVALID_BINDING_EVIDENCE',
      );
    }
  });

  it('rejects invalid inventory completeness and malformed inventory containers', () => {
    expect.assertions(2);
    const malformedCompleteness = inventoryRecord();
    Object.defineProperty(malformedCompleteness, 'inventoryCompleteness', { value: 'unknown' });
    expectDecisionError(
      () => buildLegacyWhatsAppMigrationLedger([malformedCompleteness]),
      'INVALID_INVENTORY_COMPLETENESS',
    );
    expectDecisionError(
      () =>
        buildLegacyWhatsAppMigrationLedger([
          inventoryRecord({
            inventoryGaps: [{ source: 'provider_media', reason: 'external_store_not_inventoried' }],
          }),
        ]),
      'INVALID_INVENTORY_COMPLETENESS',
    );
  });
});
