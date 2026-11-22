import { configSchema } from 'librechat-data-provider';
import { ProjectServicesError } from '@librechat/data-schemas';
import type { ProjectFilexResource } from '@librechat/data-schemas';
import { validateEffectiveFilexResources } from './filexResources';

const config = configSchema.shape.filex.parse({});

function resource(tenantId: string, groupId: string): ProjectFilexResource {
  return {
    id: `project-${groupId}`,
    revision: 1,
    tenantId,
    groupId,
    serverUrl: 'https://files.example.test',
    realm: 'shared-realm',
    rootPath: `Documents://${groupId}`,
    displayName: `Project ${groupId}`,
  };
}

test('rejects a same-tenant company endpoint reused by another project', async () => {
  await expect(
    validateEffectiveFilexResources(config, 'tenant-a', [
      resource('tenant-a', '101'),
      resource('tenant-a', '102'),
    ]),
  ).rejects.toEqual(new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID'));
});

test('validates tenant resources independently when another tenant uses the same endpoint', async () => {
  await expect(
    validateEffectiveFilexResources(config, 'tenant-a', [resource('tenant-a', '201')]),
  ).resolves.toBeUndefined();
  await expect(
    validateEffectiveFilexResources(config, 'tenant-b', [resource('tenant-b', '202')]),
  ).resolves.toBeUndefined();
});

test('replaces a same-project legacy YAML entry while preserving other legacy entries', async () => {
  const legacyConfig = configSchema.shape.filex.parse({
    resources: [
      {
        id: 'legacy-301',
        revision: 2,
        tenantId: 'tenant-a',
        groupId: '301',
        serverUrl: 'https://files.example.test',
        realm: 'shared-realm',
        rootPath: 'Documents://legacy',
        displayName: 'Legacy Project',
      },
      {
        id: 'legacy-302',
        revision: 1,
        tenantId: 'tenant-a',
        groupId: '302',
        serverUrl: 'https://archive.example.test',
        realm: 'archive-realm',
        rootPath: 'Documents://archive',
        displayName: 'Archive Project',
      },
    ],
  });

  await expect(
    validateEffectiveFilexResources(legacyConfig, 'tenant-a', [resource('tenant-a', '301')]),
  ).resolves.toBeUndefined();
});

test('requires HTTPS except for an explicitly allowed private HTTP endpoint', async () => {
  const insecure = { ...resource('tenant-a', '401'), serverUrl: 'http://10.0.0.5' };
  await expect(validateEffectiveFilexResources(config, 'tenant-a', [insecure])).rejects.toEqual(
    new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID'),
  );

  const allowedConfig = configSchema.shape.filex.parse({ allowedAddresses: ['10.0.0.5:80'] });
  await expect(
    validateEffectiveFilexResources(allowedConfig, 'tenant-a', [insecure]),
  ).resolves.toBeUndefined();
});
