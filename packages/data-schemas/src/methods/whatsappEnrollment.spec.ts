import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppEnrollmentStore } from './whatsappEnrollment';

const tenantId = 'tenant-a';
const lineId = '12345678-1234-4234-8234-123456789abc';
const accountId = '22345678-1234-4234-8234-123456789abc';
const auditId = '32345678-1234-4234-8234-123456789abc';

function enrollmentInput() {
  return {
    tenantId,
    lineId,
    accountId,
    expectedAccountId: null,
    expectedPhoneNumber: '+12025550123',
    actorUserId: 'admin-a',
    auditId,
    reason: 'Synthetic enrollment',
    label: 'Synthetic line',
    storePath: '/synthetic/account',
    timeZone: 'UTC',
  };
}

function enrollmentStore(hasActiveUser: boolean) {
  const statements: string[] = [];
  const client: WhatsAppCompanyPolicyClient = {
    query: async <Row extends object>(sql: string) => {
      statements.push(sql);
      if (sql.includes('SELECT g.generation,g.lifecycle')) {
        return {
          rows: [{ generation: 1, lifecycle: 'pending_verification' } as Row],
          rowCount: 1,
        };
      }
      if (sql.includes('AS has_active_user')) {
        return { rows: [{ has_active_user: hasActiveUser } as Row], rowCount: 1 };
      }
      if (sql.includes('FROM leaf_whatsapp_company.line_enrollments WHERE')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppCompanyPolicyPool = { connect: async () => client };
  return { statements, store: new WhatsAppEnrollmentStore(pool) };
}

it('rejects enrollment after locking the line when its current holder is gone', async () => {
  const { statements, store } = enrollmentStore(false);

  await expect(store.enroll(enrollmentInput())).rejects.toMatchObject({
    code: 'WHATSAPP_ACCESS_CONFLICT',
  });

  const lineLock = statements.findIndex((sql) => sql.includes('FOR UPDATE OF l,g'));
  const holderCheck = statements.findIndex((sql) => sql.includes('AS has_active_user'));
  expect(lineLock).toBeGreaterThan(-1);
  expect(holderCheck).toBeGreaterThan(lineLock);
  expect(statements[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
  expect(statements[holderCheck]).toContain('number_user_assignments');
  expect(statements[holderCheck]).toContain('offboarded_platform_users');
  expect(statements).toContain('ROLLBACK');
  expect(
    statements.some((sql) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.line_enrollment_attempts'),
    ),
  ).toBe(false);
  expect(statements.some((sql) => sql.includes('INSERT INTO leaf_whatsapp.connections'))).toBe(
    false,
  );
});

it('allows pending enrollment when an active holder remains assigned', async () => {
  const { statements, store } = enrollmentStore(true);

  await expect(store.enroll(enrollmentInput())).resolves.toMatchObject({
    tenantId,
    lineId,
    generation: 1,
    accountId,
    lifecycle: 'pending_verification',
  });

  expect(
    statements.some((sql) =>
      sql.includes('INSERT INTO leaf_whatsapp_company.line_enrollment_attempts'),
    ),
  ).toBe(true);
  expect(statements.some((sql) => sql.includes('INSERT INTO leaf_whatsapp.connections'))).toBe(
    true,
  );
  expect(statements).toContain('COMMIT');
});
