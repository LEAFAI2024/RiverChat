import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import {
  createModels,
  createMethods,
  tenantStorage,
  runAsSystem,
  SystemCapabilities,
} from '@librechat/data-schemas';
import type { AllMethods, SystemCapability } from '@librechat/data-schemas';
import type { Response, NextFunction } from 'express';
import type { ServerRequest } from '~/types/http';
import { generateCapabilityCheck, capabilityContextMiddleware } from '~/middleware/capabilities';
import { tenantContextMiddleware, _resetTenantMiddlewareStrictCache } from '~/middleware/tenant';
import { createContextMetricsMethods } from '../../../data-schemas/src/methods/contextMetrics';
import { createAdminContextHandler } from './diagnostics';
import { resetTenantStrictCache } from '~/tenant/policy';

let mongo: MongoMemoryServer;
let methods: AllMethods;
let userId: string;
const metrics = createContextMetricsMethods(mongoose);
const originalStrict = process.env.TENANT_ISOLATION_STRICT;
type Reply = {
  status: number;
  body: {
    message?: string;
    error?: string;
    snapshots?: { messageId: string }[];
  };
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
});
beforeEach(async () => {
  process.env.TENANT_ISOLATION_STRICT = 'false';
  resetTenantStrictCache();
  _resetTenantMiddlewareStrictCache();
  await mongoose.connection.dropDatabase();
  const user = await mongoose.models.User.create({
    name: 'Context boundary fixture',
    email: 'context-boundary@example.test',
    provider: 'local',
    role: SystemRoles.USER,
  });
  userId = user._id.toString();
  for (const tenantId of [undefined, 'tenant-a', 'tenant-b']) {
    await runAsSystem(() =>
      mongoose.models.Message.create({
        ...(tenantId ? { tenantId } : {}),
        user: userId,
        conversationId: tenantId ? `conversation-${tenantId}` : 'legacy-conversation',
        messageId: tenantId ? `message-${tenantId}` : 'legacy-message',
        sender: 'assistant',
        isCreatedByUser: false,
        text: 'must not be disclosed',
        metadata: {
          contextUsage: { breakdown: { toolTokenCounts: { zero: 0 } } },
        },
      }),
    );
  }
});
afterEach(() => {
  if (originalStrict === undefined) delete process.env.TENANT_ISOLATION_STRICT;
  else process.env.TENANT_ISOLATION_STRICT = originalStrict;
  resetTenantStrictCache();
  _resetTenantMiddlewareStrictCache();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function grant(capabilities: SystemCapability[], tenantId?: string) {
  for (const capability of capabilities) {
    await runAsSystem(() =>
      methods.grantCapability({
        principalType: PrincipalType.USER,
        principalId: userId,
        capability,
        tenantId,
      }),
    );
  }
}
const both = [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_USAGE];

/** Real middleware + grant queries + tenant ALS + real measurement query, no HTTP listener. */
function invoke(
  options: {
    tenantId?: string;
    unauthenticated?: boolean;
    query?: ServerRequest['query'];
    headerTenant?: string;
  } = {},
): Promise<Reply> {
  const req = {
    headers: options.headerTenant ? { 'x-tenant-id': options.headerTenant } : {},
    method: 'GET',
    path: '/api/admin/usage/context',
    query: options.query ?? {},
    user: options.unauthenticated
      ? undefined
      : {
          id: userId,
          role: SystemRoles.USER,
          tenantId: options.tenantId,
        },
  } as ServerRequest;
  const { requireCapability } = generateCapabilityCheck({
    getUserPrincipals: methods.getUserPrincipals,
    hasCapabilityForPrincipals: methods.hasCapabilityForPrincipals,
  });
  const stages = [
    tenantContextMiddleware,
    capabilityContextMiddleware,
    requireCapability(SystemCapabilities.ACCESS_ADMIN),
    requireCapability(SystemCapabilities.READ_USAGE),
    createAdminContextHandler(metrics),
  ];
  return new Promise((resolve, reject) => {
    let status = 200;
    const response = {
      status(value: number) {
        status = value;
        return response;
      },
      json(body: Reply['body']) {
        resolve({ status, body });
        return response;
      },
    };
    let position = 0;
    const next: NextFunction = (error?: unknown) => {
      if (error) {
        reject(error);
        return;
      }
      const stage = stages[position++];
      if (!stage) {
        reject(new Error('Middleware chain ended without response'));
        return;
      }
      try {
        Promise.resolve(stage(req, response as Response, next)).catch(reject);
      } catch (caught) {
        reject(caught);
      }
    };
    next();
  });
}

it('requires an authenticated principal before any measurement query', async () => {
  const aggregate = jest.spyOn(mongoose.models.Message, 'aggregate');
  expect((await invoke({ unauthenticated: true })).status).toBe(401);
  expect(aggregate).not.toHaveBeenCalled();
});
it.each([
  { capabilities: [] },
  { capabilities: [SystemCapabilities.ACCESS_ADMIN] },
  { capabilities: [SystemCapabilities.READ_USAGE] },
])('requires both real stored capabilities, not just one: %p', async ({ capabilities }) => {
  await grant(capabilities, 'tenant-a');
  const aggregate = jest.spyOn(mongoose.models.Message, 'aggregate');
  expect((await invoke({ tenantId: 'tenant-a' })).status).toBe(403);
  expect(aggregate).not.toHaveBeenCalled();
});
it('does not borrow grants from a different tenant', async () => {
  await grant(both, 'tenant-b');
  expect((await invoke({ tenantId: 'tenant-a' })).status).toBe(403);
});
it('derives exact scope from the authenticated principal, not a spoofed header', async () => {
  await grant(both, 'tenant-a');
  const result = await invoke({
    tenantId: 'tenant-a',
    headerTenant: 'tenant-b',
  });
  expect(result.status).toBe(200);
  expect(result.body.snapshots?.map((row) => row.messageId)).toEqual(['message-tenant-a']);
  expect(JSON.stringify(result.body)).not.toContain('must not be disclosed');
  expect(tenantStorage.getStore()).toBeUndefined();
});
it('allows only absent-tenant rows for a platform-authorized single-tenant principal', async () => {
  await grant(both);
  const result = await invoke({ headerTenant: 'tenant-b' });
  expect(result.status).toBe(200);
  expect(result.body.snapshots?.map((row) => row.messageId)).toEqual(['legacy-message']);
});
it('rejects missing tenant in trusted strict mode before database access', async () => {
  await grant(both);
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  _resetTenantMiddlewareStrictCache();
  const aggregate = jest.spyOn(mongoose.models.Message, 'aggregate');
  expect((await invoke()).status).toBe(403);
  expect(aggregate).not.toHaveBeenCalled();
});
it('rejects a request using SYSTEM even if capabilities were granted', async () => {
  await grant(both);
  expect((await invoke({ tenantId: '__SYSTEM__' })).status).toBe(403);
});
it.each([{ tenantId: 'tenant-b' }, { userId: 'someone-else' }])(
  'rejects ownership/scope query overrides: %p',
  async (query) => {
    await grant(both, 'tenant-a');
    const aggregate = jest.spyOn(mongoose.models.Message, 'aggregate');
    expect((await invoke({ tenantId: 'tenant-a', query })).status).toBe(400);
    expect(aggregate).not.toHaveBeenCalled();
  },
);
it('returns no other tenant records when the exact conversation belongs elsewhere', async () => {
  await grant(both, 'tenant-a');
  expect(
    await invoke({
      tenantId: 'tenant-a',
      query: { conversationId: 'conversation-tenant-b' },
    }),
  ).toEqual({ status: 200, body: { snapshots: [] } });
});
it('reports corrupt persisted accounting as HTTP failure, not a filtered successful result', async () => {
  await grant(both, 'tenant-a');
  await runAsSystem(async () =>
    mongoose.models.Message.updateOne(
      { messageId: 'message-tenant-a' },
      {
        $set: {
          'metadata.contextUsage.breakdown.toolTokenCounts': {
            private_tool: -1,
          },
        },
      },
    ),
  );
  expect(await invoke({ tenantId: 'tenant-a' })).toEqual({
    status: 500,
    body: { error: 'CONTEXT_DIAGNOSTICS_READ_FAILED' },
  });
});
it('rechecks grants on a later request after revocation', async () => {
  await grant(both, 'tenant-a');
  expect((await invoke({ tenantId: 'tenant-a' })).status).toBe(200);
  await runAsSystem(() =>
    methods.revokeCapability({
      principalType: PrincipalType.USER,
      principalId: userId,
      capability: SystemCapabilities.READ_USAGE,
      tenantId: 'tenant-a',
    }),
  );
  expect((await invoke({ tenantId: 'tenant-a' })).status).toBe(403);
});
