import type { CapabilityCatalogDescriptor } from 'librechat-data-provider';
import type { CapabilityCatalogMethods } from '@librechat/data-schemas';
import { createCapabilityCatalogService } from './catalog';

const descriptor: CapabilityCatalogDescriptor = {
  moduleId: 'files',
  sourceKind: 'api',
  sourceRef: 'trusted-service',
  name: 'read',
  callRef: 'native-read',
  category: 'files',
  keywords: ['document'],
  description: 'Read a document',
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  enabled: true,
  revision: '1',
};
const context = { tenantId: 'tenant-a', actorUserId: 'actor-a' };
const store: jest.Mocked<CapabilityCatalogMethods> = {
  initializeIndexes: jest.fn(),
  publishModule: jest.fn(),
  readModule: jest.fn(),
  listModules: jest.fn(),
  publish: jest.fn(),
  read: jest.fn(),
  readMany: jest.fn(),
  listManagedKeys: jest.fn(),
  list: jest.fn(),
};
beforeEach(() => jest.resetAllMocks());
test('module registration uses management authorization and keeps the source revision', async () => {
  const module = {
    moduleId: 'files',
    name: 'Files',
    description: 'File tools',
    enabled: true,
    revision: 'v1',
  };
  store.publishModule.mockResolvedValue({ ok: true, value: { module, version: 1 } });
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  expect(await service.publishModule({}, { descriptor: module, expectedVersion: null })).toEqual({
    ok: true,
    value: { module, version: 1 },
  });
  expect(store.publishModule).toHaveBeenCalledWith('tenant-a', 'actor-a', module, null);
  expect(
    (
      await service.publishModule(
        {},
        { descriptor: { ...module, moduleId: '' }, expectedVersion: null },
      )
    ).ok,
  ).toBe(false);
  expect(store.publishModule).toHaveBeenCalledTimes(1);
});
test('publication accepts module metadata only after source authorization', async () => {
  store.publish.mockResolvedValue({ ok: true, value: { descriptor, version: 1 } });
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  const request = { descriptor, expectedVersion: null };
  expect(await service.publish({}, request)).toEqual({
    ok: true,
    value: { descriptor, version: 1 },
  });
  expect(store.publish).toHaveBeenCalledWith('tenant-a', 'actor-a', descriptor, null);
  expect((await service.publish({}, { ...request, extra: 'invalid' })).ok).toBe(false);
  const denied = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: false, error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } }),
  });
  expect((await denied.publish({}, request)).ok).toBe(false);
  expect(store.publish).toHaveBeenCalledTimes(1);
});
test('rejects invalid input and output JSON Schema before publication', async () => {
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  for (const invalid of [
    { ...descriptor, inputSchema: { type: 'object', properties: 'not-an-object' } },
    { ...descriptor, inputSchema: { type: 'object', required: 'not-an-array' } },
    { ...descriptor, outputSchema: { type: 'object', required: 'not-an-array' } },
  ]) {
    expect(await service.publish({}, { descriptor: invalid, expectedVersion: null })).toEqual({
      ok: false,
      error: { code: 'CAPABILITY_CATALOG_INPUT_INVALID' },
    });
  }
  expect(store.publish).not.toHaveBeenCalled();
});
const supportedSchemaCases: Array<[string, Record<string, unknown>]> = [
  [
    'explicit 2020-12',
    {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { query: { type: 'string' } },
    },
  ],
  [
    'default 2020-12',
    {
      type: 'array',
      prefixItems: [{ type: 'string' }],
      items: false,
    },
  ],
  [
    'explicit draft-07',
    {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'array',
      items: [{ type: 'string' }],
      additionalItems: false,
    },
  ],
];
test.each(supportedSchemaCases)(
  'accepts a valid %s input schema without changing it',
  async (_dialect, inputSchema) => {
    const submittedDescriptor = { ...descriptor, inputSchema };
    store.publish.mockResolvedValue({
      ok: true,
      value: { descriptor: submittedDescriptor, version: 1 },
    });
    const service = createCapabilityCatalogService({
      store,
      authorize: async () => ({ ok: true, value: context }),
      selectAvailable: async () => ({ ok: true, value: [] }),
      authorizeSource: async () => ({ ok: true, value: true }),
    });
    expect(
      await service.publish({}, { descriptor: submittedDescriptor, expectedVersion: null }),
    ).toEqual({ ok: true, value: { descriptor: submittedDescriptor, version: 1 } });
    expect(store.publish).toHaveBeenCalledWith('tenant-a', 'actor-a', submittedDescriptor, null);
    expect(store.publish).toHaveBeenCalledTimes(1);
  },
);
const invalidSchemaCases: Array<[string, Record<string, unknown>]> = [
  [
    'invalid 2020-12 keyword shape',
    {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'array',
      prefixItems: { type: 'string' },
    },
  ],
  [
    'invalid default 2020-12 keyword shape',
    {
      type: 'array',
      prefixItems: { type: 'string' },
    },
  ],
  [
    'unknown dialect',
    {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      type: 'object',
    },
  ],
];
test.each(invalidSchemaCases)(
  'rejects %s before source authorization or publication',
  async (_case, inputSchema) => {
    const authorizeSource = jest.fn(async () => ({ ok: true as const, value: true as const }));
    const service = createCapabilityCatalogService({
      store,
      authorize: async () => ({ ok: true, value: context }),
      selectAvailable: async () => ({ ok: true, value: [] }),
      authorizeSource,
    });
    expect(
      await service.publish(
        {},
        { descriptor: { ...descriptor, inputSchema }, expectedVersion: null },
      ),
    ).toEqual({ ok: false, error: { code: 'CAPABILITY_CATALOG_INPUT_INVALID' } });
    expect(authorizeSource).not.toHaveBeenCalled();
    expect(store.publish).not.toHaveBeenCalled();
  },
);
test('listing queries only the server-selected capabilities and stops when authorization fails', async () => {
  store.list.mockResolvedValue({ entries: [], next: null });
  const selected = [
    { sourceKind: 'api' as const, sourceRef: descriptor.sourceRef, name: descriptor.name },
  ];
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: selected }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  expect((await service.list({}, { limit: 10 })).ok).toBe(true);
  expect(store.list).toHaveBeenCalledWith('tenant-a', 'actor-a', { limit: 10 }, selected);
  expect((await service.list({}, { limit: 10, after: 'a'.repeat(64) + '\n' })).ok).toBe(false);
  const denied = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: false, error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } }),
    selectAvailable: async () => {
      throw new Error('must not select');
    },
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  expect((await denied.list({}, { limit: 10 })).ok).toBe(false);
  expect(store.list).toHaveBeenCalledTimes(1);
});
test('management can recover the version of a disabled source after a lost response', async () => {
  const disabled = { ...descriptor, enabled: false };
  store.read.mockResolvedValue({ descriptor: disabled, version: 4 });
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  expect(
    await service.read(
      {},
      { sourceKind: 'api', sourceRef: descriptor.sourceRef, name: descriptor.name },
    ),
  ).toEqual({ ok: true, value: { descriptor: disabled, version: 4 } });
});
test('batch lookup reads only authorized keys in one store call', async () => {
  const key = {
    sourceKind: 'api' as const,
    sourceRef: descriptor.sourceRef,
    name: descriptor.name,
  };
  store.readMany.mockResolvedValue([{ descriptor, version: 1 }]);
  const service = createCapabilityCatalogService({
    store,
    authorize: async () => ({ ok: true, value: context }),
    selectAvailable: async () => ({ ok: true, value: [key] }),
    authorizeSource: async () => ({ ok: true, value: true }),
  });
  const result = await service.lookup({}, { keys: [key, { ...key, name: 'forbidden' }] });
  expect(result).toEqual({ ok: true, value: [{ descriptor, version: 1 }] });
  expect(store.readMany).toHaveBeenCalledTimes(1);
  expect(store.readMany).toHaveBeenCalledWith('tenant-a', 'actor-a', [key]);
  expect((await service.lookup({}, { keys: [] })).ok).toBe(false);
});
