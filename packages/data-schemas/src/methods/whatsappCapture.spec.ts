import type { WhatsAppCompanyPolicyClient } from './whatsappCompanyPolicy';
import { companyCapturedAccess } from './whatsappCapture';

const scope = {
  tenantId: 'tenant-a',
  lineId: '12345678-1234-4234-8234-123456789abc',
  identityGeneration: 2,
  providerAccountReference: 'account-a',
};

it('requires the explicit holder when requested and rejects a missing match', async () => {
  const calls: Array<{ sql: string; parameters?: readonly unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    query: async <Row extends object>(sql: string, parameters?: readonly unknown[]) => {
      calls.push({ sql, parameters });
      return { rows: [] as Row[], rowCount: 0 };
    },
    release: jest.fn(),
  };

  await expect(companyCapturedAccess(client, scope, 'holder', 'chat', undefined, false, true))
    .rejects.toMatchObject({ code: 'WHATSAPP_ACCESS_DENIED' });
  expect(calls[0].parameters).toEqual([
    'tenant-a', scope.lineId, 2, 'chat', 'account-a', 'holder', null, false, true,
  ]);
  expect(calls[0].sql).toContain('holder.tenant_id=c.tenant_id');
  expect(calls[0].sql).toContain('holder.line_id=c.line_id');
  expect(calls[0].sql).toContain('holder.user_id=$6');
  expect(calls[0].sql).toContain('offboarded_platform_users');
});
