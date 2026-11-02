import type { WhatsAppCompanyPolicyPool } from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyStore } from './whatsappCompanyPolicy';

const tenantId = 'tenant-a';
const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const auditId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const input = {
  tenantId,
  lineId,
  receivingEnabled: true,
  dailySummaryEnabled: false,
  timeZone: 'Asia/Singapore',
  expectedRevision: 0,
  auditId,
  changedByUserId: 'admin-a',
  reason: 'Set the company policy',
  occurredAt: '2026-10-23T01:00:00.000Z',
};

function setup() {
  const queries: { sql: string; values?: unknown[] }[] = [];
  const release = jest.fn();
  let lineExists = true;
  let storedRevision: number | null = null;
  const pool: WhatsAppCompanyPolicyPool = {
    async connect() {
      return {
        async query<Row extends object = object>(sql: string, values?: unknown[]) {
          queries.push({ sql, values });
          if (sql.includes('FROM leaf_whatsapp_company.lines')) {
            return {
              rows: lineExists ? [{ line_id: lineId, number_type: 'company' }] : [],
              rowCount: lineExists ? 1 : 0,
            } as {
              rows: Row[];
              rowCount: number;
            };
          }
          if (sql.includes('FROM leaf_whatsapp_company.line_policies')) {
            const rows =
              storedRevision === null
                ? []
                : [
                    {
                      receiving_enabled: true,
                      daily_summary_enabled: false,
                      time_zone: 'Asia/Singapore',
                      revision: storedRevision,
                    },
                  ];
            return { rows, rowCount: rows.length } as { rows: Row[]; rowCount: number };
          }
          if (sql.includes('INSERT INTO leaf_whatsapp_company.admin_audit_events')) {
            return { rows: [], rowCount: 1 } as { rows: Row[]; rowCount: number };
          }
          if (sql.includes('INSERT INTO leaf_whatsapp_company.line_policies')) {
            return {
              rows: [
                {
                  receiving_enabled: input.receivingEnabled,
                  daily_summary_enabled: input.dailySummaryEnabled,
                  time_zone: input.timeZone,
                  revision: (storedRevision ?? 0) + 1,
                },
              ],
              rowCount: 1,
            } as { rows: Row[]; rowCount: number };
          }
          return { rows: [], rowCount: 0 } as { rows: Row[]; rowCount: number };
        },
        release,
      };
    },
  };
  return {
    store: new WhatsAppCompanyPolicyStore(pool),
    queries,
    release,
    setLineExists(value: boolean) {
      lineExists = value;
    },
    setRevision(value: number | null) {
      storedRevision = value;
    },
  };
}

test('persists policy and audit atomically under the tenant and line', async () => {
  const state = setup();
  await expect(state.store.set(input)).resolves.toEqual({
    receivingEnabled: true,
    dailySummaryEnabled: false,
    timeZone: 'Asia/Singapore',
    revision: 1,
  });
  expect(state.queries.map(({ sql }) => sql.trim().split(' ')[0])).toEqual([
    'BEGIN',
    'SELECT',
    'SELECT',
    'INSERT',
    'INSERT',
    'COMMIT',
  ]);
  expect(state.queries[3].values).toEqual([
    tenantId,
    auditId,
    lineId,
    'admin-a',
    input.reason,
    input.occurredAt,
  ]);
  expect(state.release).toHaveBeenCalledWith(false);
});

test('missing line and stale revision roll back without a policy write', async () => {
  const state = setup();
  state.setLineExists(false);
  await expect(state.store.set(input)).rejects.toMatchObject({ code: 'COMPANY_LINE_NOT_FOUND' });
  expect(state.queries.some(({ sql }) => sql.includes('INSERT INTO'))).toBe(false);
  expect(state.queries[state.queries.length - 1]?.sql).toBe('ROLLBACK');

  const stale = setup();
  stale.setRevision(2);
  await expect(stale.store.set(input)).rejects.toMatchObject({ code: 'POLICY_REVISION_CONFLICT' });
  expect(stale.queries.some(({ sql }) => sql.includes('INSERT INTO'))).toBe(false);
  expect(stale.queries[stale.queries.length - 1]?.sql).toBe('ROLLBACK');
});

test('rejects invalid time zones before opening a connection', async () => {
  const state = setup();
  await expect(state.store.set({ ...input, timeZone: 'Invalid/Zone' })).rejects.toMatchObject({
    code: 'POLICY_INVALID',
  });
  expect(state.queries).toEqual([]);
});
