import { configSchema } from 'librechat-data-provider';
import type {
  ProjectFilexResource,
  ProjectServiceClient,
  ProjectServicePool,
} from './projectServices';
import { ProjectServicesError, ProjectServicesStore } from './projectServices';

interface StoredSetting {
  tenantId: string;
  groupId: string;
  enabled: boolean;
  resource: ProjectFilexResource | null;
  updatedByUserId: string | null;
  updatedAt: Date;
}

interface StoredRiverchatSetting {
  tenantId: string;
  groupId: string;
  enabled: boolean;
  updatedByUserId: string;
  updatedAt: Date;
}

interface StoredBrowserSetting {
  tenantId: string;
  groupId: string;
  enabled: boolean;
  updatedByUserId: string;
  updatedAt: Date;
}

class ProjectServicesTestDatabase implements ProjectServicePool {
  private readonly settings = new Map<string, StoredSetting>();
  private readonly riverchatSettings = new Map<string, StoredRiverchatSetting>();
  private readonly browserSettings = new Map<string, StoredBrowserSetting>();
  readonly browserSettingQueries: string[] = [];
  readonly projectExistenceQueries: string[] = [];
  readonly projectServiceWrites: string[] = [];
  readonly membershipOnlyProjects = new Set<string>();
  private readonly lockTails = new Map<string, Promise<void>>();

  async connect(): Promise<ProjectServiceClient> {
    let pending: StoredSetting | undefined;
    let pendingRiverchat: StoredRiverchatSetting | undefined;
    let pendingBrowser: StoredBrowserSetting | undefined;
    let releaseLock: (() => void) | undefined;
    const client: ProjectServiceClient = {
      query: async <Row extends object = object>(sql: string, values: unknown[] = []) => {
        let rows: object[] = [];
        if (sql.includes('pg_advisory_xact_lock')) {
          const lockKey = String(values[0]);
          const predecessor = this.lockTails.get(lockKey) ?? Promise.resolve();
          let unlock: (() => void) | undefined;
          const current = new Promise<void>((resolve) => {
            unlock = resolve;
          });
          this.lockTails.set(lockKey, current);
          await predecessor;
          releaseLock = () => {
            if (this.lockTails.get(lockKey) === current) this.lockTails.delete(lockKey);
            unlock?.();
          };
        } else if (sql.includes('SELECT EXISTS (')) {
          this.projectExistenceQueries.push(sql);
          const [tenantId, groupId] = values as [string, string];
          rows = [
            {
              present: !this.membershipOnlyProjects.has(JSON.stringify([tenantId, groupId])),
            },
          ];
        } else if (
          sql.includes('SELECT group_id,service_key,enabled,updated_by_user_id,updated_at')
        ) {
          const tenantId = String(values[0]);
          const settingMap = sql.includes("service_key='browser'")
            ? this.browserSettings
            : this.riverchatSettings;
          rows = [...settingMap.values()]
            .filter((setting) => setting.tenantId === tenantId)
            .sort((first, second) => first.groupId.localeCompare(second.groupId))
            .map((setting) => ({
              group_id: setting.groupId,
              service_key: sql.includes("service_key='browser'") ? 'browser' : 'riverchat',
              enabled: setting.enabled,
              updated_by_user_id: setting.updatedByUserId,
              updated_at: setting.updatedAt,
            }));
        } else if (sql.includes("VALUES ($1,$2,'riverchat',$3,$4,NULL")) {
          const [tenantId, groupId, enabled, actorUserId] = values as [
            string,
            string,
            boolean,
            string,
          ];
          pendingRiverchat = {
            tenantId,
            groupId,
            enabled,
            updatedByUserId: actorUserId,
            updatedAt: new Date('2026-11-23T00:00:00.000Z'),
          };
          rows = [
            {
              group_id: groupId,
              service_key: 'riverchat',
              enabled,
              updated_by_user_id: actorUserId,
              updated_at: pendingRiverchat.updatedAt,
            },
          ];
        } else if (sql.includes("VALUES ($1,$2,'browser',$3,$4,NULL")) {
          const [tenantId, groupId, enabled, actorUserId] = values as [
            string,
            string,
            boolean,
            string,
          ];
          pendingBrowser = {
            tenantId,
            groupId,
            enabled,
            updatedByUserId: actorUserId,
            updatedAt: new Date('2026-11-23T00:00:00.000Z'),
          };
          rows = [
            {
              group_id: groupId,
              service_key: 'browser',
              enabled,
              updated_by_user_id: actorUserId,
              updated_at: pendingBrowser.updatedAt,
            },
          ];
        } else if (sql.includes('SELECT ps.enabled')) {
          this.browserSettingQueries.push(sql);
          const [tenantId, groupId] = values as [string, string];
          const setting = this.browserSettings.get(JSON.stringify([tenantId, groupId]));
          rows = setting ? [{ enabled: setting.enabled }] : [];
        } else if (sql.includes('SELECT group_id,service_config')) {
          const tenantId = String(values[0]);
          rows = [...this.settings.values()]
            .filter((setting) => setting.tenantId === tenantId)
            .map((setting) => ({
              group_id: setting.groupId,
              service_config: setting.resource,
            }));
        } else if (sql.includes('INSERT INTO leaf_foundation.project_services')) {
          this.projectServiceWrites.push(sql);
          const [tenantId, groupId, actorUserId, resourceJson] = values as [
            string,
            string,
            string,
            string,
          ];
          const previous = this.settings.get(JSON.stringify([tenantId, groupId]));
          pending = {
            tenantId,
            groupId,
            enabled: previous?.enabled ?? false,
            resource: JSON.parse(resourceJson) as ProjectFilexResource,
            updatedByUserId: actorUserId,
            updatedAt: new Date('2026-11-22T00:00:00.000Z'),
          };
          rows = [
            {
              enabled: pending.enabled,
              updated_by_user_id: actorUserId,
              updated_at: pending.updatedAt,
            },
          ];
        } else if (sql.includes('COMMIT')) {
          if (pending) {
            this.settings.set(JSON.stringify([pending.tenantId, pending.groupId]), pending);
          }
          if (pendingRiverchat) {
            this.riverchatSettings.set(
              JSON.stringify([pendingRiverchat.tenantId, pendingRiverchat.groupId]),
              pendingRiverchat,
            );
          }
          if (pendingBrowser) {
            this.browserSettings.set(
              JSON.stringify([pendingBrowser.tenantId, pendingBrowser.groupId]),
              pendingBrowser,
            );
          }
          releaseLock?.();
        } else if (sql.includes('ROLLBACK')) {
          pending = undefined;
          pendingRiverchat = undefined;
          pendingBrowser = undefined;
          releaseLock?.();
        } else if (
          sql.includes('SELECT group_id,enabled,service_config,updated_by_user_id,updated_at')
        ) {
          const tenantId = String(values[0]);
          rows = [...this.settings.values()]
            .filter((setting) => setting.tenantId === tenantId)
            .map((setting) => ({
              group_id: setting.groupId,
              enabled: setting.enabled,
              service_config: setting.resource,
              updated_by_user_id: setting.updatedByUserId,
              updated_at: setting.updatedAt,
            }));
        }
        return { rows: rows as Row[], rowCount: rows.length };
      },
      release: () => releaseLock?.(),
    };
    return client;
  }
}

const filexBase = configSchema.shape.filex.parse({});

function validateForTenant(tenantId: string, base = filexBase) {
  return (managedResources: ProjectFilexResource[]) => {
    const managedGroupIds = new Set(managedResources.map((resource) => resource.groupId));
    try {
      configSchema.shape.filex.parse({
        ...base,
        resources: [
          ...base.resources.filter(
            (resource) => resource.tenantId !== tenantId || !managedGroupIds.has(resource.groupId),
          ),
          ...managedResources,
        ],
      });
    } catch {
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    }
  };
}

function input(tenantId: string, groupId: string, realm = 'shared-realm') {
  return {
    tenantId,
    groupId,
    actorUserId: 'admin-user',
    resource: {
      serverUrl: 'https://files.example.test',
      realm,
      rootPath: `Documents://${groupId}`,
      displayName: `Project ${groupId}`,
    },
    validateEffectiveResources: validateForTenant(tenantId),
  };
}

test('rejects a same-tenant company endpoint conflict and preserves the prior setting', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());
  await store.setFilexResource(input('tenant-a', '101'));

  await expect(store.setFilexResource(input('tenant-a', '102'))).rejects.toBeInstanceOf(
    ProjectServicesError,
  );
  await expect(store.listFilexSettings('tenant-a')).resolves.toMatchObject([
    { groupId: '101', resource: { rootPath: 'Documents://101', revision: 1 } },
  ]);
});

test('serializes concurrent project resource writes across one tenant', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());
  const results = await Promise.allSettled([
    store.setFilexResource(input('tenant-a', '201')),
    store.setFilexResource(input('tenant-a', '202')),
  ]);

  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  await expect(store.listFilexSettings('tenant-a')).resolves.toHaveLength(1);
});

test('allows the same FileX endpoint in independent tenants', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());
  await expect(store.setFilexResource(input('tenant-a', '301'))).resolves.toMatchObject({
    resource: { tenantId: 'tenant-a', groupId: '301' },
  });
  await expect(store.setFilexResource(input('tenant-b', '302'))).resolves.toMatchObject({
    resource: { tenantId: 'tenant-b', groupId: '302' },
  });
});

test('replaces an existing YAML resource for its group without rejecting legacy config', async () => {
  const tenantId = 'tenant-a';
  const base = configSchema.shape.filex.parse({
    resources: [
      {
        id: 'legacy-company',
        revision: 4,
        tenantId,
        groupId: '401',
        serverUrl: 'https://files.example.test',
        realm: 'shared-realm',
        rootPath: 'Documents://legacy',
        displayName: 'Legacy project files',
      },
    ],
  });
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());

  await expect(
    store.setFilexResource({
      ...input(tenantId, '401'),
      validateEffectiveResources: validateForTenant(tenantId, base),
    }),
  ).resolves.toMatchObject({ resource: { rootPath: 'Documents://401', revision: 1 } });
});

test('rejects a multiply encoded traversal root before any database write', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());

  await expect(
    store.setFilexResource({
      ...input('tenant-a', '501'),
      resource: { ...input('tenant-a', '501').resource, rootPath: 'Documents://folder/%252e%252e' },
    }),
  ).rejects.toMatchObject({ code: 'PROJECT_SERVICE_RESOURCE_INVALID' });
});

test.each(['enable', 'configure'] as const)(
  'rejects a membership-only project when attempting to %s FileX',
  async (operation) => {
    const database = new ProjectServicesTestDatabase();
    const store = new ProjectServicesStore(database);
    const tenantId = 'tenant-b';
    const groupId = '801';
    database.membershipOnlyProjects.add(JSON.stringify([tenantId, groupId]));

    const result =
      operation === 'enable'
        ? store.setFilexEnabled({ tenantId, groupId, enabled: true, actorUserId: 'admin-user' })
        : store.setFilexResource(input(tenantId, groupId));

    await expect(result).rejects.toMatchObject({
      code: 'PROJECT_SERVICE_PROJECT_NOT_FOUND',
    });
    expect(database.projectExistenceQueries).toHaveLength(1);
    expect(database.projectExistenceQueries[0]).toContain('FROM leaf_foundation.projects');
    expect(database.projectExistenceQueries[0]).not.toContain('leaf_foundation.memberships');
    expect(database.projectServiceWrites).toHaveLength(0);
  },
);

test('keeps RiverChat switches separate from existing FileX settings', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());
  await store.setFilexResource({
    ...input('tenant-a', '601'),
    validateEffectiveResources: validateForTenant('tenant-a'),
  });
  await store.setRiverchatEnabled({
    tenantId: 'tenant-a',
    groupId: '601',
    enabled: true,
    actorUserId: 'riverchat-admin',
  });

  await expect(store.listFilexSettings('tenant-a')).resolves.toMatchObject([
    {
      groupId: '601',
      enabled: false,
      resource: { rootPath: 'Documents://601' },
    },
  ]);
  await expect(store.listRiverchatSettings('tenant-a')).resolves.toEqual([
    {
      groupId: '601',
      serviceKey: 'riverchat',
      enabled: true,
      updatedByUserId: 'riverchat-admin',
      updatedAt: '2026-11-23T00:00:00.000Z',
    },
  ]);
});

test('an unconfigured RiverChat switch reads as no stored setting and writes only on explicit update', async () => {
  const store = new ProjectServicesStore(new ProjectServicesTestDatabase());
  await expect(store.listRiverchatSettings('tenant-a')).resolves.toEqual([]);

  await store.setRiverchatEnabled({
    tenantId: 'tenant-a',
    groupId: '602',
    enabled: false,
    actorUserId: 'riverchat-admin',
  });
  await expect(store.listRiverchatSettings('tenant-a')).resolves.toMatchObject([
    { groupId: '602', serviceKey: 'riverchat', enabled: false },
  ]);
});

test('Browser project setting fails closed until enabled and is scoped by tenant and group', async () => {
  const database = new ProjectServicesTestDatabase();
  const store = new ProjectServicesStore(database);

  await expect(store.isBrowserEnabled('tenant-a', '701')).resolves.toBe(false);
  await expect(
    store.setBrowserEnabled({
      tenantId: 'tenant-a',
      groupId: '701',
      enabled: true,
      actorUserId: 'sales-admin',
    }),
  ).resolves.toMatchObject({ groupId: '701', serviceKey: 'browser', enabled: true });
  await expect(store.isBrowserEnabled('tenant-a', '701')).resolves.toBe(true);
  expect(database.browserSettingQueries[0]).not.toContain('leaf_foundation.memberships');
  await expect(store.isBrowserEnabled('tenant-b', '701')).resolves.toBe(false);
  await expect(store.isBrowserEnabled('tenant-a', '702')).resolves.toBe(false);

  await store.setBrowserEnabled({
    tenantId: 'tenant-a',
    groupId: '701',
    enabled: false,
    actorUserId: 'sales-admin',
  });
  await expect(store.isBrowserEnabled('tenant-a', '701')).resolves.toBe(false);
  await expect(store.listBrowserSettings('tenant-a')).resolves.toMatchObject([
    { groupId: '701', serviceKey: 'browser', enabled: false },
  ]);
  await expect(store.listBrowserSettings('tenant-b')).resolves.toEqual([]);
});
