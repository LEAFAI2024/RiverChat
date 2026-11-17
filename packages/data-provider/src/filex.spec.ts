import { configSchema } from './config';

const resource = {
  id: 'hillcrest',
  revision: 1,
  tenantId: 'tenant',
  groupId: '764',
  serverUrl: 'https://files.example.test',
  realm: 'hillcrest',
  rootPath: 'Documents://764',
  displayName: 'Hillcrest',
};

it('uses the verified RiverChat email for proxy identity and needs no per-user FileX credentials', () => {
  const config = configSchema.shape.filex.parse({ resources: [resource] });
  expect(config.proxyAuthEmailHeader).toBe('X-Auth-Email');
});

it('ignores legacy per-user identity and token bindings without returning them', () => {
  const parsed = configSchema.shape.filex.parse({
    resources: [
      {
        ...resource,
        identities: [{ riverUserId: 'employee', filexUserId: 2, tokenEnv: 'FILEX_READ' }],
      },
    ],
  });
  expect(parsed.resources[0]).not.toHaveProperty('identities');
  expect(JSON.stringify(parsed)).not.toContain('FILEX_READ');
});

it('keeps distinct project endpoint conflicts available for runtime validation', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [
        resource,
        {
          ...resource,
          id: 'hillcrest-secondary',
          serverUrl: 'https://files-secondary.example.test/filex',
        },
      ],
    }).success,
  ).toBe(true);
});

it('rejects duplicate resource IDs', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [resource, { ...resource, serverUrl: 'https://files-secondary.example.test' }],
    }).success,
  ).toBe(false);
});

it('allows separate projects to share a FileX service with separate project roots', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [
        resource,
        { ...resource, id: 'another-project', groupId: '765', rootPath: 'Documents://765' },
      ],
    }).success,
  ).toBe(true);
});
