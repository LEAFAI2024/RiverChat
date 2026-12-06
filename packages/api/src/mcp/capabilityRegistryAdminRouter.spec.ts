import express from 'express';
import supertest from 'supertest';
import { tenantStorage } from '@librechat/data-schemas';
import type {
  CapabilityRegistryMethods,
  CapabilityRegistryWriteResult,
} from '@librechat/data-schemas';
import type { CapabilityExecutionDescriptor } from 'librechat-data-provider';
import { createCapabilityRegistryAdminRouter } from './capabilityRegistryAdminRouter';

const tenantId = 'tenant-a';
const ownerId = '642000000000000000000001';
const otherId = '642000000000000000000002';
const descriptor: CapabilityExecutionDescriptor = {
  capabilityId: 'rc.example.message.send',
  revision: 'send-v1',
  operation: 'send',
  effect: 'write',
  executionRole: 'normal',
  sourceKind: 'api',
  sourceRef: 'example-source',
  sourceRevision: 'example-source-rev-1',
  toolName: 'leaf_example_send',
  description: 'Send an example message.',
  inputSchema: { type: 'object' },
};

const entry = { descriptor, version: 3, enabled: true };

function createStore(): jest.Mocked<CapabilityRegistryMethods> {
  return {
    readRegistryEntry: jest.fn().mockResolvedValue(entry),
    listRegistryEntries: jest.fn().mockResolvedValue({ entries: [entry], next: null }),
    setRegistryEntryEnabled: jest.fn().mockResolvedValue({
      ok: true,
      value: { ...entry, enabled: false, version: 4 },
    }),
  };
}

function createApp(input: {
  actor?: string;
  scopeTenant?: string;
  owner?: boolean;
  store?: jest.Mocked<CapabilityRegistryMethods>;
  unavailable?: boolean;
}) {
  const store = input.store ?? createStore();
  const reportUnavailable = jest.fn();
  const app = express();
  app.use(express.json());
  app.use(
    '/api/admin/capability-registry',
    createCapabilityRegistryAdminRouter({
      requireJwtAuth: (request, _response, next) => {
        Object.assign(request, {
          user: { id: input.actor ?? ownerId },
          requestId: 'client-supplied-request-id',
        });
        tenantStorage.run(
          { tenantId: input.scopeTenant ?? tenantId, userId: input.actor ?? ownerId },
          next,
        );
      },
      currentScope: () => tenantStorage.getStore(),
      readAdministrationAccess: async (userId) => ({
        userId,
        ownerUserId: input.owner === false ? otherId : userId,
        isOwner: input.owner !== false,
      }),
      resolveRegistry: () => (input.unavailable ? undefined : store),
      reportUnavailable,
    }),
  );
  return { app, store, reportUnavailable };
}

test('only the authenticated system Owner can manage the active tenant registry', async () => {
  const { app, store } = createApp({});

  await supertest(app)
    .get('/api/admin/capability-registry?limit=25&enabled=true')
    .expect(200, { entries: [entry], next: null });
  await supertest(app)
    .get('/api/admin/capability-registry/entry?capabilityId=rc.example.message.send&operation=send')
    .expect(200, entry);

  expect(store.listRegistryEntries).toHaveBeenCalledWith(tenantId, { limit: 25, enabled: true });
  expect(store.readRegistryEntry).toHaveBeenCalledWith(tenantId, {
    capabilityId: descriptor.capabilityId,
    operation: 'send',
  });
});

test('a non-owner is denied before registry reads or writes', async () => {
  const store = createStore();
  const { app } = createApp({ owner: false, store });

  await supertest(app).get('/api/admin/capability-registry?limit=25').expect(403, {
    code: 'CAPABILITY_REGISTRY_FORBIDDEN',
  });
  await supertest(app)
    .patch('/api/admin/capability-registry/entry')
    .send({
      capabilityId: descriptor.capabilityId,
      operation: 'send',
      enabled: false,
      expectedVersion: 3,
      expectedDescriptor: descriptor,
    })
    .expect(403, { code: 'CAPABILITY_REGISTRY_FORBIDDEN' });

  expect(store.listRegistryEntries).not.toHaveBeenCalled();
  expect(store.setRegistryEntryEnabled).not.toHaveBeenCalled();
});

test('tenant scope is taken from the authenticated request context, never a query or body field', async () => {
  const store = createStore();
  const { app } = createApp({ store });

  await supertest(app)
    .get('/api/admin/capability-registry?limit=25&tenantId=tenant-attacker')
    .expect(400, { code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });
  await supertest(app)
    .patch('/api/admin/capability-registry/entry')
    .send({
      capabilityId: descriptor.capabilityId,
      operation: 'send',
      enabled: false,
      expectedVersion: 3,
      expectedDescriptor: descriptor,
      tenantId: 'tenant-attacker',
    })
    .expect(400, { code: 'CAPABILITY_REGISTRY_INPUT_INVALID' });

  expect(store.listRegistryEntries).not.toHaveBeenCalled();
  expect(store.setRegistryEntryEnabled).not.toHaveBeenCalled();
});

test('enable and disable use exact descriptor and version CAS with server actor and request identity', async () => {
  const store = createStore();
  const { app } = createApp({ store });

  await supertest(app)
    .patch('/api/admin/capability-registry/entry')
    .send({
      capabilityId: descriptor.capabilityId,
      operation: 'send',
      enabled: false,
      expectedVersion: 3,
      expectedDescriptor: descriptor,
    })
    .expect(200, { ...entry, enabled: false, version: 4 });

  const [usedTenantId, input] = store.setRegistryEntryEnabled.mock.calls[0] as Parameters<
    CapabilityRegistryMethods['setRegistryEntryEnabled']
  >;
  expect(usedTenantId).toBe(tenantId);
  expect(input).toMatchObject({
    capabilityId: descriptor.capabilityId,
    operation: 'send',
    enabled: false,
    expectedVersion: 3,
    expectedDescriptor: descriptor,
    actorUserId: ownerId,
  });
  expect(input.requestId).toMatch(/^[0-9a-f-]{36}$/i);
});

test('a stale CAS is returned as conflict and does not publish or replace a descriptor', async () => {
  const store = createStore();
  store.setRegistryEntryEnabled.mockResolvedValue({
    ok: false,
    error: { code: 'CAPABILITY_REGISTRY_VERSION_CONFLICT' },
  } satisfies CapabilityRegistryWriteResult);
  const { app } = createApp({ store });

  await supertest(app)
    .patch('/api/admin/capability-registry/entry')
    .send({
      capabilityId: descriptor.capabilityId,
      operation: 'send',
      enabled: false,
      expectedVersion: 2,
      expectedDescriptor: descriptor,
    })
    .expect(409, { code: 'CAPABILITY_REGISTRY_VERSION_CONFLICT' });
  expect(store.setRegistryEntryEnabled).toHaveBeenCalledTimes(1);
});

test('management fails closed when the runtime registry is not initialized', async () => {
  const { app, reportUnavailable } = createApp({ unavailable: true });

  await supertest(app)
    .get('/api/admin/capability-registry?limit=25')
    .expect(503, { code: 'CAPABILITY_REGISTRY_UNAVAILABLE' });
  expect(reportUnavailable).not.toHaveBeenCalled();
});

test('unknown routes and unsupported methods are not allowed', async () => {
  const { app } = createApp({});

  const unsupportedMethod = await supertest(app).post('/api/admin/capability-registry/entry');
  expect(unsupportedMethod.status).toBe(405);
  expect(unsupportedMethod.body).toEqual({ code: 'METHOD_NOT_ALLOWED' });

  const unknownRoute = await supertest(app).get('/api/admin/capability-registry/unknown');
  expect(unknownRoute.status).toBe(405);
  expect(unknownRoute.body).toEqual({ code: 'METHOD_NOT_ALLOWED' });
});
