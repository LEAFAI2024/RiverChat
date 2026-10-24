import { Pool } from 'pg';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';

const url = process.env.TEST_POSTGRES_URL;
const integration = url ? describe : describe.skip;

integration('native WhatsApp backup table contract in synthetic PostgreSQL', () => {
  const pool = new Pool({ connectionString: url });
  const container = process.env.WHATSAPP_SYNTHETIC_CONTAINER;
  const common = resolve(__dirname, '../../../../../scripts/native-whatsapp-backup.ps1');
  const tenantId = 'synthetic-backup';
  const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const companyId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const role = 'wa_number_test';
  const database = 'wa_number_test';
  let restored: Pool;

  beforeAll(async () => {
    if (!container || !/^wa-number-name-synthetic-[0-9]+$/.test(container))
      throw new Error('SYNTHETIC_CONTAINER_REQUIRED');
    const parsed = new URL(url!);
    if (
      parsed.hostname !== '127.0.0.1' ||
      parsed.port !== '55452' ||
      parsed.pathname !== `/${database}`
    )
      throw new Error('SYNTHETIC_DATABASE_REQUIRED');
    await pool.query('DROP SCHEMA IF EXISTS leaf_whatsapp_company CASCADE');
    await pool.query('DROP DATABASE IF EXISTS wa_number_restore WITH (FORCE)');
    await bootstrapWhatsAppCompanyLineSchema(pool);
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.lines (tenant_id,line_id,display_name,created_by_user_id) VALUES ($1,$2,'Backup phone','synthetic-admin')`,
      [tenantId, lineId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.companies (tenant_id,company_id,name,revision,created_by_user_id) VALUES ($1,$2,'Backup company',1,'synthetic-admin')`,
      [tenantId, companyId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.company_numbers (tenant_id,company_id,line_id,enabled,revision) VALUES ($1,$2,$3,true,1)`,
      [tenantId, companyId, lineId],
    );
    await pool.query(`CREATE DATABASE wa_number_restore`);
    const target = new URL(url!);
    target.pathname = '/wa_number_restore';
    restored = new Pool({ connectionString: target.toString() });
  });
  afterAll(async () => {
    if (restored) await restored.end();
    await pool.end();
  });

  function tableSql(version: number): string {
    const script = `. '${common.replaceAll("'", "''")}'; Get-NativeCompanyTableSql ${version}`;
    return execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { encoding: 'utf8' },
    ).trim();
  }

  test.each([4, 5])(
    'version %i dumps and restores exactly its real rows including historical grants when present',
    async (version) => {
      if (version === 5) {
        await pool.query(
          `CREATE TABLE leaf_whatsapp_company.line_grants (tenant_id text NOT NULL,group_id text NOT NULL,line_id uuid NOT NULL,river_user_id text NOT NULL,can_pair boolean NOT NULL,PRIMARY KEY(tenant_id,group_id,line_id,river_user_id))`,
        );
        await pool.query(
          `INSERT INTO leaf_whatsapp_company.line_grants VALUES ($1,'764',$2,'synthetic-user',true)`,
          [tenantId, lineId],
        );
      }
      const sql = tableSql(version);
      const snapshot = async (connection: Pool) =>
        (await connection.query<{ tables: object }>(`SELECT json_build_object(${sql}) AS tables`))
          .rows[0].tables;
      const before = await snapshot(pool);
      const tables = (
        await pool.query<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables WHERE table_schema='leaf_whatsapp_company' ORDER BY table_name`,
        )
      ).rows.map((row) => `leaf_whatsapp_company.${row.table_name}`);
      expect(Object.keys(before).sort()).toEqual(tables);
      expect(Object.keys(before)).toHaveLength(version === 4 ? 32 : 33);
      if (version === 5)
        expect(before).toHaveProperty(['leaf_whatsapp_company.line_grants', 'row_count'], 1);
      const dump = execFileSync(
        'docker',
        [
          'exec',
          container!,
          'pg_dump',
          '-U',
          role,
          '-d',
          database,
          '--schema=leaf_whatsapp_company',
          '--no-owner',
          '--no-privileges',
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      await restored.query('DROP SCHEMA IF EXISTS leaf_whatsapp_company CASCADE');
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          container!,
          'psql',
          '-X',
          '-v',
          'ON_ERROR_STOP=1',
          '-U',
          role,
          '-d',
          'wa_number_restore',
        ],
        { input: dump, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      expect(await snapshot(restored)).toEqual(before);
      expect(
        (await restored.query(`SELECT name FROM leaf_whatsapp_company.companies`)).rows,
      ).toEqual([{ name: 'Backup company' }]);
    },
  );
});
