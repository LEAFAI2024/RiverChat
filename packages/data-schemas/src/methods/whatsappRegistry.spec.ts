import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WHATSAPP_COMPANY_REGISTRY_SCHEMA, WhatsAppRegistryStore } from './whatsappRegistry';

const tenantId = 'tenant-a';
const companyId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';

test('classifies historical company registrations and requires explicit type for future rows', () => {
  const addType = WHATSAPP_COMPANY_REGISTRY_SCHEMA.find((sql) =>
    sql.includes('ADD COLUMN IF NOT EXISTS number_type'),
  );
  const backfillType = WHATSAPP_COMPANY_REGISTRY_SCHEMA.find((sql) =>
    sql.includes("UPDATE leaf_whatsapp_company.lines SET number_type='company'"),
  );
  const constrainType = WHATSAPP_COMPANY_REGISTRY_SCHEMA.find((sql) =>
    sql.includes('ALTER COLUMN number_type DROP DEFAULT'),
  );

  expect(addType).not.toContain('DEFAULT');
  expect(backfillType).toBeDefined();
  expect(constrainType).toContain('ALTER COLUMN number_type SET NOT NULL');
});

function createRegistry() {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      let rows: object[] = [];
      if (
        sql.includes('SELECT 1 FROM leaf_whatsapp_company.companies') ||
        sql.includes('SELECT 1 FROM leaf_foundation.projects') ||
        sql.includes('SELECT 1 FROM leaf_whatsapp_company.lines')
      ) {
        rows = [{}];
      } else if (sql.includes('SELECT number_type FROM leaf_whatsapp_company.lines')) {
        rows = [{ number_type: 'company' }];
      } else if (sql.includes('FROM leaf_foundation.identities')) {
        rows = [
          {
            river_user_id: 'river-user-a',
            leaf_user_id: 'leaf-user-a',
            name: 'Teow',
          },
        ];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppCompanyPolicyPool = { connect: async () => client };
  return { registry: new WhatsAppRegistryStore(pool), statements };
}

test('lists only verified identity mappings for the requested tenant', async () => {
  const { registry, statements } = createRegistry();

  await expect(registry.listTenantPlatformIdentities(tenantId)).resolves.toEqual([
    {
      riverUserId: 'river-user-a',
      leafUserId: 'leaf-user-a',
      displayName: 'Teow',
    },
  ]);

  expect(statements[0]).toMatchObject({
    values: [tenantId],
  });
  expect(statements[0].sql).toContain('tenant_id=$1 AND verified_at IS NOT NULL');
});

test('reads one exact verified identity binding without enumerating the tenant directory', async () => {
  const { registry, statements } = createRegistry();

  await expect(
    registry.getTenantPlatformIdentityBinding(tenantId, 'river-user-a'),
  ).resolves.toEqual({
    riverUserId: 'river-user-a',
    leafUserId: 'leaf-user-a',
  });

  expect(statements[0]).toMatchObject({ values: [tenantId, 'river-user-a'] });
  expect(statements[0].sql).toContain(
    'tenant_id=$1 AND river_user_id=$2 AND verified_at IS NOT NULL',
  );
});

test('returns null when the exact verified identity binding is absent', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>() {
      return { rows: [] as Row[], rowCount: 0 };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.getTenantPlatformIdentityBinding(tenantId, 'river-user-missing'),
  ).resolves.toBe(null);
  expect(client.release).toHaveBeenCalledTimes(1);
});

test('rejects multiple exact verified identity rows instead of choosing one', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>() {
      return {
        rows: [
          { river_user_id: 'river-user-a', leaf_user_id: 'leaf-user-a' },
          { river_user_id: 'river-user-a', leaf_user_id: 'leaf-user-b' },
        ] as Row[],
        rowCount: 2,
      };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.getTenantPlatformIdentityBinding(tenantId, 'river-user-a'),
  ).rejects.toMatchObject({
    code: 'WHATSAPP_REGISTRY_IDENTITY_AMBIGUOUS',
  });
  expect(client.release).toHaveBeenCalledTimes(1);
});

test('rejects an invalid identity mapping instead of returning a partial directory', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      return {
        rows: [{ river_user_id: 'river-user-a', leaf_user_id: '', name: 'Teow' }] as Row[],
        rowCount: 1,
      };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(registry.listTenantPlatformIdentities(tenantId)).rejects.toMatchObject({
    code: 'WHATSAPP_REGISTRY_RECORD_INVALID',
  });
  expect(client.release).toHaveBeenCalledTimes(1);
});

const audit = {
  tenantId,
  expectedRevision: 0,
  enabled: true,
  auditId: '32345678-1234-4234-8234-123456789abc',
  actorUserId: 'admin-a',
  reason: 'Configure relationship',
};

test('serializes initial Project Company relationships by tenant and LEAF Group ID', async () => {
  const { registry, statements } = createRegistry();

  await registry.setProjectCompany({ ...audit, groupId: 'group-a', companyId });

  const lock = statements.find(({ sql }) => sql.includes('pg_advisory_xact_lock'));
  const projectRead = statements.findIndex(({ sql }) =>
    sql.includes('FROM leaf_foundation.projects'),
  );
  const currentRead = statements.findIndex(
    ({ sql }) => sql.includes('project_companies') && sql.includes('FOR UPDATE'),
  );
  expect(lock?.values).toEqual([
    JSON.stringify(['leaf.whatsapp.registry-link', tenantId, 'project_company', 'group-a']),
  ]);
  expect(statements.findIndex(({ sql }) => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(
    projectRead,
  );
  expect(projectRead).toBeLessThan(currentRead);
});

test('serializes initial Company Number relationships by tenant, Company, and Number', async () => {
  const { registry, statements } = createRegistry();

  await registry.setCompanyNumber({ ...audit, companyId, lineId });

  const lock = statements.find(({ sql }) => sql.includes('pg_advisory_xact_lock'));
  const currentRead = statements.findIndex(
    ({ sql }) => sql.includes('company_numbers') && sql.includes('FOR UPDATE'),
  );
  expect(lock?.values).toEqual([
    JSON.stringify(['leaf.whatsapp.registry-link', tenantId, 'company_number', companyId, lineId]),
  ]);
  expect(statements.findIndex(({ sql }) => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(
    currentRead,
  );
});

test('audits a private classification and refuses conversion while Company data or links remain', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      let rows: object[] = [];
      if (sql.includes('SELECT number_type,number_type_revision')) {
        rows = [{ number_type: 'company', number_type_revision: 0 }];
      } else if (sql.includes('AS company_linked')) {
        rows = [
          {
            company_linked: false,
            project_linked: false,
            policy_linked: false,
            company_data_exists: false,
          },
        ];
      } else if (sql.includes('AS registration_activity_exists')) {
        rows = [{ registration_activity_exists: false }];
      } else if (sql.includes('SELECT assignment.user_id FROM')) {
        rows = [{ user_id: 'holder-a' }];
      } else if (sql.includes('SELECT action,resource_id,changed_by_user_id,reason')) {
        rows = [
          {
            action: 'number.type',
            resource_id: lineId,
            changed_by_user_id: 'admin-a',
            reason: 'Set private ownership',
          },
        ];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.setNumberType({
      tenantId,
      lineId,
      numberType: 'private',
      expectedRevision: 0,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Set private ownership',
    }),
  ).resolves.toEqual({ lineId, numberType: 'private', revision: 1 });

  const privateFence = statements.find(({ sql }) => sql.includes('AS company_linked'));
  expect(privateFence?.sql).toContain('project_lines');
  expect(privateFence?.sql).toContain('line_policies');
  expect(privateFence?.sql).toContain('leaf_whatsapp_company.chats');
  expect(privateFence?.sql).toContain('leaf_whatsapp_company.messages');
});

test('rejects private classification while company history remains', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string) {
      let rows: object[] = [];
      if (sql.includes('SELECT number_type,number_type_revision')) {
        rows = [{ number_type: 'company', number_type_revision: 0 }];
      } else if (sql.includes('AS company_linked')) {
        rows = [
          {
            company_linked: false,
            project_linked: false,
            policy_linked: false,
            company_data_exists: true,
          },
        ];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.setNumberType({
      tenantId,
      lineId,
      numberType: 'private',
      expectedRevision: 0,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Set private ownership',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
});

test('allows an unused private registration to become a company number', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      let rows: object[] = [];
      if (sql.includes('SELECT number_type,number_type_revision')) {
        rows = [{ number_type: 'private', number_type_revision: 2 }];
      } else if (sql.includes('AS registration_activity_exists')) {
        rows = [{ registration_activity_exists: false }];
      } else if (sql.includes('SELECT assignment.user_id FROM')) {
        rows = [{ user_id: 'holder-a' }];
      } else if (sql.includes('SELECT action,resource_id,changed_by_user_id,reason')) {
        rows = [
          {
            action: 'number.type',
            resource_id: lineId,
            changed_by_user_id: 'admin-a',
            reason: 'Correct unused registration type',
          },
        ];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.setNumberType({
      tenantId,
      lineId,
      numberType: 'company',
      expectedRevision: 2,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Correct unused registration type',
    }),
  ).resolves.toEqual({ lineId, numberType: 'company', revision: 3 });
  expect(
    statements.find(({ sql }) => sql.includes('AS registration_activity_exists'))?.sql,
  ).toContain('line_enrollment_attempts');
  expect(
    statements.find(({ sql }) => sql.includes('AS registration_activity_exists'))?.sql,
  ).toContain('identity_generations');
});

test('rejects private-to-company conversion after a private pairing or verified identity exists', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string) {
      let rows: object[] = [];
      if (sql.includes('SELECT number_type,number_type_revision')) {
        rows = [{ number_type: 'private', number_type_revision: 0 }];
      } else if (sql.includes('AS registration_activity_exists')) {
        rows = [{ registration_activity_exists: true }];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.setNumberType({
      tenantId,
      lineId,
      numberType: 'company',
      expectedRevision: 0,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Share private history',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
});

test('rejects company-to-private conversion after pairing or verified identity exists', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string) {
      let rows: object[] = [];
      if (sql.includes('SELECT number_type,number_type_revision')) {
        rows = [{ number_type: 'company', number_type_revision: 0 }];
      } else if (sql.includes('AS company_linked')) {
        rows = [
          {
            company_linked: false,
            project_linked: false,
            policy_linked: false,
            company_data_exists: false,
          },
        ];
      } else if (sql.includes('AS registration_activity_exists')) {
        rows = [{ registration_activity_exists: true }];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.setNumberType({
      tenantId,
      lineId,
      numberType: 'private',
      expectedRevision: 0,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Keep prior company history private',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
});

test('unassigning a private number releases the previous holder source claim for a later owner', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('SELECT number_type FROM leaf_whatsapp_company.lines'))
        return { rows: [{ number_type: 'private' }] as Row[], rowCount: 1 };
      if (
        sql.includes('SELECT user_id,revision FROM leaf_whatsapp_company.number_user_assignments')
      )
        return { rows: [{ user_id: 'old-holder', revision: 2 }] as Row[], rowCount: 1 };
      if (sql.includes('AS registration_activity_exists'))
        return { rows: [{ registration_activity_exists: false }] as Row[], rowCount: 1 };
      return { rows: [] as Row[], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await registry.assignNumberToUser({
    tenantId,
    lineId,
    userId: null,
    expectedRevision: 2,
    auditId: '32345678-1234-4234-8234-123456789abc',
    actorUserId: 'admin-a',
    reason: 'Unassign before handover',
  });

  expect(statements.find(({ sql }) => sql.includes('UPDATE leaf_whatsapp.accounts'))).toMatchObject(
    {
      values: [tenantId, 'old-holder', lineId],
    },
  );
});

test('rejects reassignment of a paired private number to protect the previous holder history', async () => {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('SELECT number_type FROM leaf_whatsapp_company.lines'))
        return { rows: [{ number_type: 'private' }] as Row[], rowCount: 1 };
      if (
        sql.includes('SELECT user_id,revision FROM leaf_whatsapp_company.number_user_assignments')
      )
        return { rows: [{ user_id: 'old-holder', revision: 2 }] as Row[], rowCount: 1 };
      if (sql.includes('AS registration_activity_exists'))
        return { rows: [{ registration_activity_exists: true }] as Row[], rowCount: 1 };
      return { rows: [] as Row[], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.assignNumberToUser({
      tenantId,
      lineId,
      userId: 'new-holder',
      expectedRevision: 2,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Transfer private number',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
  expect(
    statements.some(({ sql }) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.number_user_assignments'),
    ),
  ).toBe(false);
  expect(
    statements.find(({ sql }) => sql.includes('AS registration_activity_exists'))?.sql,
  ).toContain('line_enrollments');
});

test('rejects assigning a private number with registration history but no current holder', async () => {
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string) {
      if (sql.includes('SELECT number_type FROM leaf_whatsapp_company.lines'))
        return { rows: [{ number_type: 'private' }] as Row[], rowCount: 1 };
      if (
        sql.includes('SELECT user_id,revision FROM leaf_whatsapp_company.number_user_assignments')
      )
        return { rows: [{ user_id: null, revision: 2 }] as Row[], rowCount: 1 };
      if (sql.includes('AS registration_activity_exists'))
        return { rows: [{ registration_activity_exists: true }] as Row[], rowCount: 1 };
      return { rows: [] as Row[], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const registry = new WhatsAppRegistryStore({ connect: async () => client });

  await expect(
    registry.assignNumberToUser({
      tenantId,
      lineId,
      userId: 'new-holder',
      expectedRevision: 2,
      auditId: '32345678-1234-4234-8234-123456789abc',
      actorUserId: 'admin-a',
      reason: 'Assign private number with prior history',
    }),
  ).rejects.toMatchObject({ code: 'WHATSAPP_REGISTRY_CONFLICT' });
});
