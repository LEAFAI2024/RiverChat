import { configSchema } from './config';

const identity = {
  riverUserId: 'employee',
  filexUserId: 2,
  tokenEnv: 'FILEX_READ',
  uploadTokenEnv: 'FILEX_WRITE',
};
const resource = {
  id: 'hillcrest',
  revision: 1,
  tenantId: 'tenant',
  groupId: '764',
  serverUrl: 'https://files.example.test',
  realm: 'hillcrest',
  rootPath: 'Documents://764',
  displayName: 'Hillcrest',
  identities: [identity],
};
it('requires separate server read and write credential bindings', () => {
  expect(configSchema.shape.filex.safeParse({ resources: [resource] }).success).toBe(true);
  expect(
    configSchema.shape.filex.safeParse({
      resources: [
        { ...resource, identities: [{ ...identity, uploadTokenEnv: identity.tokenEnv }] },
      ],
    }).success,
  ).toBe(false);
});
it('rejects an upload credential on an individual read grant', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [{ ...resource, identities: [{ ...identity, readGrant: true }] }],
    }).success,
  ).toBe(false);
});
it('refuses a write credential shared with another employee read binding', () => {
  expect(
    configSchema.shape.filex.safeParse({
      resources: [
        {
          ...resource,
          identities: [identity, { riverUserId: 'other', filexUserId: 3, tokenEnv: 'FILEX_WRITE' }],
        },
      ],
    }).success,
  ).toBe(false);
});
