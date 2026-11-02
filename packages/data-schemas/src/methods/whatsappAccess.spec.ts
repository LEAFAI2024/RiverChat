import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { companyLineAccessSql, WhatsAppAccessStore } from './whatsappAccess';

const lineId = '12345678-1234-4234-8234-123456789abc';

it('resolves Project Number access independently of Company links', async () => {
  const statements: string[] = [];
  const client: WhatsAppCompanyPolicyClient = {
    query: async <Row extends object>(sql: string) => {
      statements.push(sql);
      return { rows: [{ line_id: lineId } as unknown as Row], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppCompanyPolicyPool = { connect: async () => client };
  const store = new WhatsAppAccessStore(pool);

  await expect(store.projectMemberLineIds('tenant-a', 'user-a')).resolves.toEqual([lineId]);
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain('leaf_whatsapp_company.project_lines');
  expect(statements[0]).toContain('leaf_foundation.memberships');
  expect(statements[0]).toContain('ORDER BY p.line_id::text');
  expect(statements[0]).not.toContain('project_companies');
  expect(statements[0]).not.toContain('company_numbers');
});

it('resolves a Number only through the exact enabled Project and active membership', async () => {
  const statements: string[] = [];
  let values: readonly unknown[] = [];
  const client: WhatsAppCompanyPolicyClient = {
    query: async <Row extends object>(sql: string, parameters?: readonly unknown[]) => {
      statements.push(sql);
      values = parameters ?? [];
      return { rows: [{ line_id: lineId } as unknown as Row], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppCompanyPolicyPool = { connect: async () => client };
  const store = new WhatsAppAccessStore(pool);

  await expect(store.projectMemberLineIdsForGroup('tenant-a', 'user-a', '901')).resolves.toEqual([
    lineId,
  ]);
  expect(statements[0]).toContain('p.group_id=$3');
  expect(statements[0]).toContain('m.group_id=p.group_id');
  expect(statements[0]).toContain('m.revoked_at IS NULL');
  expect(statements[0]).toContain('p.enabled');
  expect(statements[0]).toContain('offboarded_platform_users');
  expect(values).toEqual(['tenant-a', 'user-a', '901']);
  expect(client.release).toHaveBeenCalledTimes(1);
});

it('rejects an invalid Group before opening a database connection', async () => {
  const connect = jest.fn<ReturnType<WhatsAppCompanyPolicyPool['connect']>, []>();
  const store = new WhatsAppAccessStore({ connect });

  await expect(
    store.projectMemberLineIdsForGroup('tenant-a', 'user-a', 'group-901'),
  ).rejects.toMatchObject({
    code: 'WHATSAPP_ACCESS_INVALID',
  });
  expect(connect).not.toHaveBeenCalled();
});

it('applies caller membership checks to direct Project Number relationships', () => {
  const sql = companyLineAccessSql('line', '$1', '$2');

  expect(sql).toContain('leaf_whatsapp_company.project_lines');
  expect(sql).toContain('leaf_foundation.memberships');
  expect(sql).toContain("registered.number_type='company'");
  expect(sql).not.toContain('project_companies');
  expect(sql).not.toContain('company_numbers');
});

it('limits private line data access to its active assigned holder', () => {
  const sql = companyLineAccessSql('line', '$1', '$2');

  expect(sql).toContain("registered.number_type='private'");
  expect(sql).toContain('holder.user_id=$1');
  expect(sql).toContain('offboard.platform_user_id=holder.user_id');
  expect(sql).toContain("registered.number_type='company'");
});
