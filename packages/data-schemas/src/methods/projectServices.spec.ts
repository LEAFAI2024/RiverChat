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

class ProjectServicesTestDatabase implements ProjectServicePool {
  private readonly settings = new Map<string, StoredSetting>();
  private readonly lockTails = new Map<string, Promise<void>>();

  async connect(): Promise<ProjectServiceClient> {
    let pending: StoredSetting | undefined;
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
          rows = [{ present: true }];
        } else if (sql.includes('SELECT group_id,service_config')) {
          const tenantId = String(values[0]);
          rows = [...this.settings.values()]
            .filter((setting) => setting.tenantId === tenantId)
            .map((setting) => ({
              group_id: setting.groupId,
              service_config: setting.resource,
            }));
        } else if (sql.includes("INSERT INTO leaf_foundation.project_services")) {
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
          releaseLock?.();
        } else if (sql.includes('ROLLBACK')) {
          pending = undefined;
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
            (resource) =>
              resource.tenantId !== tenantId || !managedGroupIds.has(resource.groupId),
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
