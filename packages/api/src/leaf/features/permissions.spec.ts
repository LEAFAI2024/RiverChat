import express from 'express';
import request from 'supertest';
import { PermissionTypes } from 'librechat-data-provider';
import type { IRole, IUser } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { LeafFeature, LeafFeatureAction } from './permissions';
import {
  LeafFeatureError,
  authorizeLeafRemoteTool,
  createLeafFeatureAuthorizer,
  createLeafFeatureMiddleware,
  createLeafFeatureRouteGate,
  createLeafRequestAuth,
  leafFeatureAction,
  leafRouteRequirements,
} from './permissions';
import { FoundationError } from '../foundation/types';
import pmsCatalog from '../mcp/pms.json';

const features: LeafFeature[] = [
  PermissionTypes.LEAF_TASKS,
  PermissionTypes.LEAF_WORK_ORDERS,
  PermissionTypes.LEAF_TODOS,
  PermissionTypes.LEAF_NOTEBOOK,
  PermissionTypes.LEAF_WHATSAPP,
  PermissionTypes.LEAF_CONTACTS,
  PermissionTypes.LEAF_CALENDAR,
  PermissionTypes.LEAF_EMAIL,
  PermissionTypes.LEAF_VOICE,
  'LEAF_WIKI' as LeafFeature,
];
const wikiFeature: LeafFeature = 'LEAF_WIKI' as LeafFeature;
const enabled = { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: true };
function role(permissions: object): IRole {
  return { name: 'TEST', permissions } as IRole;
}
const auth: RequestHandler = (req, _res, next) => {
  req.user = { id: 'authenticated-user', role: req.get('X-Test-Role') ?? 'TEST' } as IUser;
  next();
};
function appFor(feature: LeafFeature, getRoleByName: () => Promise<IRole | null>) {
  const app = express();
  const business = jest.fn((_req, res) => res.json({ success: true }));
  app.use(express.json(), auth, createLeafFeatureMiddleware({ getRoleByName }, feature));
  app.use(business);
  return { app, business };
}

it.each(features)(
  'denies %s before any business service, including forged body permissions',
  async (feature) => {
    const getRoleByName = jest.fn(async () => role({ [feature]: { ...enabled, USE: false } }));
    const { app, business } = appFor(feature, getRoleByName);
    const result = await request(app)
      .post('/')
      .send({ role: 'ADMIN', permissions: { [feature]: enabled } });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({
      error_code:
        feature === PermissionTypes.LEAF_EMAIL
          ? 'LEAF_FEATURE_NOT_AVAILABLE'
          : 'LEAF_FEATURE_DENIED',
      write_allowed: false,
    });
    expect(business).not.toHaveBeenCalled();
  },
);

it.each(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'])(
  'requires USE and the action for %s',
  async (method) => {
    const getRoleByName = jest.fn(async () => role({ LEAF_NOTEBOOK: { USE: true } }));
    const { app, business } = appFor(PermissionTypes.LEAF_NOTEBOOK, getRoleByName);
    const result = await request(app)[method.toLowerCase() as 'get']('/');
    expect(result.status).toBe(403);
    expect(business).not.toHaveBeenCalled();
  },
);

it.each([null, new Error('role database unavailable')])(
  'returns 503 without fallback when role lookup fails: %s',
  async (failure) => {
    const getRoleByName = jest.fn(async () => {
      if (failure instanceof Error) throw failure;
      return failure;
    });
    const { app, business } = appFor(PermissionTypes.LEAF_TODOS, getRoleByName);
    const result = await request(app).get('/').set('X-Test-Role', 'ADMIN');
    expect(result.status).toBe(503);
    expect(result.body.error_code).toBe('LEAF_ROLE_LOOKUP_UNAVAILABLE');
    expect(getRoleByName).toHaveBeenCalledTimes(1);
    expect(business).not.toHaveBeenCalled();
  },
);

it('returns 401 for an invalid scoped LEAF session before Email handlers run', async () => {
  const app = express();
  const business = jest.fn((_req, res) => res.json({ success: true }));
  const getRoleForRequest = jest.fn(async () => {
    throw new FoundationError('LEAF_ROLE_SCOPE_SESSION_INVALID');
  });
  app.use(
    express.json(),
    auth,
    createLeafFeatureMiddleware({ getRoleForRequest }, PermissionTypes.LEAF_EMAIL),
    business,
  );

  const result = await request(app)
    .get('/email/private/mailboxes')
    .set('X-Test-Role', 'EMAIL_USER');

  expect(result.status).toBe(401);
  expect(result.body).toMatchObject({
    error_code: 'LEAF_ROLE_SCOPE_SESSION_INVALID',
    code: 'LEAF_ROLE_SCOPE_SESSION_INVALID',
    write_allowed: false,
  });
  expect(business).not.toHaveBeenCalled();
});

it('keeps request-scoped role storage failures at 503', async () => {
  const app = express();
  const business = jest.fn((_req, res) => res.json({ success: true }));
  const getRoleForRequest = jest.fn(async () => {
    throw new Error('role database unavailable');
  });
  app.use(
    express.json(),
    auth,
    createLeafFeatureMiddleware({ getRoleForRequest }, PermissionTypes.LEAF_EMAIL),
    business,
  );

  const result = await request(app)
    .get('/email/private/mailboxes')
    .set('X-Test-Role', 'EMAIL_USER');

  expect(result.status).toBe(503);
  expect(result.body.error_code).toBe('LEAF_ROLE_LOOKUP_UNAVAILABLE');
  expect(business).not.toHaveBeenCalled();
});

it('never grants ADMIN an absent permission block or truthy malformed boolean', async () => {
  for (const permissions of [{}, { LEAF_TODOS: { USE: true, READ: 'true' } }]) {
    const { app, business } = appFor(PermissionTypes.LEAF_TODOS, async () => role(permissions));
    expect((await request(app).get('/').set('X-Test-Role', 'ADMIN')).status).toBe(403);
    expect(business).not.toHaveBeenCalled();
  }
});

it('grants Wiki only from its own explicit role block, not PMS or Task permissions', async () => {
  const req = Object.create(express.request) as Request;
  req.user = { id: 'wiki-user', role: 'WIKI_READER' } as IUser;
  const getRoleByName = jest.fn(async () =>
    role({
      [PermissionTypes.LEAF_TASKS]: enabled,
      [PermissionTypes.LEAF_WORK_ORDERS]: enabled,
    }),
  );
  const authorize = createLeafFeatureAuthorizer(req, { getRoleByName });
  await expect(authorize(wikiFeature, 'READ')).rejects.toMatchObject({
    status: 403,
    code: 'LEAF_FEATURE_DENIED',
  });
  expect(getRoleByName).toHaveBeenCalledTimes(1);
});

it('allows Wiki reads only when LEAF_WIKI USE and READ are both explicit', async () => {
  const req = Object.create(express.request) as Request;
  req.user = { id: 'wiki-user', role: 'WIKI_READER' } as IUser;
  const getRoleByName = jest.fn(async () =>
    role({
      [wikiFeature]: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
    }),
  );
  const authorize = createLeafFeatureAuthorizer(req, { getRoleByName });
  await expect(authorize(wikiFeature, 'READ')).resolves.toBeUndefined();
  await expect(authorize(wikiFeature, 'DELETE')).rejects.toMatchObject({
    status: 403,
    code: 'LEAF_FEATURE_DENIED',
  });
});

it('loads the role once across concurrent feature/actions, but evaluates a changed role', async () => {
  const req = Object.create(express.request) as Request;
  const user = { id: 'user', role: 'ENABLED' } as IUser;
  req.user = user;
  const getRoleByName = jest.fn(async (name: string) =>
    role(name === 'ENABLED' ? { LEAF_TASKS: enabled, LEAF_WORK_ORDERS: enabled } : {}),
  );
  const authorize = createLeafFeatureAuthorizer(req, { getRoleByName });
  await Promise.all([
    authorize(PermissionTypes.LEAF_TASKS, 'READ'),
    authorize(PermissionTypes.LEAF_TASKS, 'CREATE'),
    authorize(PermissionTypes.LEAF_WORK_ORDERS, 'UPDATE'),
    authorize(PermissionTypes.LEAF_TASKS, 'READ'),
  ]);
  expect(getRoleByName).toHaveBeenCalledTimes(1);
  user.role = 'DISABLED';
  await expect(authorize(PermissionTypes.LEAF_TASKS, 'READ')).rejects.toMatchObject({
    status: 403,
  });
  expect(getRoleByName).toHaveBeenCalledTimes(2);
});

it('does not reuse an unscoped role when a request-scoped reader is supplied', async () => {
  const req = Object.create(express.request) as Request;
  req.user = { id: 'user', role: 'USER' } as IUser;
  const getRoleByName = jest.fn(async () => role({ LEAF_TODOS: enabled }));
  const getRoleForRequest = jest.fn(async () => role({}));
  await createLeafFeatureAuthorizer(req, { getRoleByName })(PermissionTypes.LEAF_TODOS, 'READ');
  await expect(
    createLeafFeatureAuthorizer(req, { getRoleForRequest })(PermissionTypes.LEAF_TODOS, 'READ'),
  ).rejects.toMatchObject({ status: 403 });
  expect(getRoleForRequest).toHaveBeenCalledWith(req, 'USER');
});

it('does not reuse enabled permissions across HTTP requests after a role change', async () => {
  let permissions: object = { LEAF_TODOS: enabled };
  const getRoleByName = jest.fn(async () => role(permissions));
  const { app, business } = appFor(PermissionTypes.LEAF_TODOS, getRoleByName);
  expect((await request(app).get('/')).status).toBe(200);
  permissions = {};
  expect((await request(app).get('/')).status).toBe(403);
  expect(business).toHaveBeenCalledTimes(1);
  expect(getRoleByName).toHaveBeenCalledTimes(2);
});

it('denies unauthenticated access and a missing server role dependency', async () => {
  await expect(
    createLeafFeatureAuthorizer({} as Request, {})(PermissionTypes.LEAF_TODOS, 'READ'),
  ).rejects.toMatchObject({ status: 401 });
  const req = Object.create(express.request) as Request;
  req.user = { id: 'user', role: 'ADMIN' } as IUser;
  await expect(
    createLeafFeatureAuthorizer(req, {})(PermissionTypes.LEAF_TODOS, 'READ'),
  ).rejects.toMatchObject({ status: 503 });
});

it.each(['GET', 'POST', 'PATCH', 'DELETE'])(
  'allows calendar %s only with the corresponding granted permission',
  async (method) => {
    const getRoleByName = jest.fn(async () => role({ LEAF_CALENDAR: enabled }));
    const { app, business } = appFor(PermissionTypes.LEAF_CALENDAR, getRoleByName);
    expect((await request(app)[method.toLowerCase() as 'get']('/')).status).toBe(200);
    expect(business).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['GET', 'READ'],
  ['POST', 'CREATE'],
  ['PATCH', 'UPDATE'],
  ['DELETE', 'DELETE'],
] as const)('denies calendar %s when %s is missing', async (method, bit) => {
  const getRoleByName = jest.fn(async () => role({ LEAF_CALENDAR: { ...enabled, [bit]: false } }));
  const { app, business } = appFor(PermissionTypes.LEAF_CALENDAR, getRoleByName);
  expect((await request(app)[method.toLowerCase() as 'get']('/')).status).toBe(403);
  expect(business).not.toHaveBeenCalled();
});

it('authorizes email reads only with USE and READ, and rejects old write grants', async () => {
  const getRoleByName = jest.fn(async () => role({ LEAF_EMAIL: enabled }));
  const { app, business } = appFor(PermissionTypes.LEAF_EMAIL, getRoleByName);
  expect((await request(app).get('/')).status).toBe(200);
  expect((await request(app).post('/')).status).toBe(403);
  expect((await request(app).patch('/')).status).toBe(403);
  expect((await request(app).put('/')).status).toBe(403);
  expect((await request(app).delete('/')).status).toBe(403);
  expect(business).toHaveBeenCalledTimes(1);
});

it('denies email authorization with no action or mixed read and write actions', async () => {
  const req = Object.create(express.request) as Request;
  req.user = { id: 'user', role: 'ADMIN' } as IUser;
  const authorize = createLeafFeatureAuthorizer(req, {
    getRoleByName: async () => role({ LEAF_EMAIL: enabled }),
  });
  await expect(authorize(PermissionTypes.LEAF_EMAIL)).rejects.toMatchObject({ status: 403 });
  await expect(authorize(PermissionTypes.LEAF_EMAIL, 'READ', 'UPDATE')).rejects.toMatchObject({
    status: 403,
  });
});

it.each([
  { USE: false, READ: true },
  { USE: true, READ: false },
])('denies email reads when a required bit is missing: %j', async (bits) => {
  const { app, business } = appFor(PermissionTypes.LEAF_EMAIL, async () =>
    role({ LEAF_EMAIL: bits }),
  );
  expect((await request(app).get('/')).status).toBe(403);
  expect(business).not.toHaveBeenCalled();
});

it.each<[string, string, LeafFeatureAction]>([
  ['GET', '/', 'READ'],
  ['POST', '/', 'CREATE'],
  ['PATCH', '/', 'UPDATE'],
  ['PUT', '/', 'UPDATE'],
  ['DELETE', '/', 'DELETE'],
  ['POST', '/search', 'READ'],
  ['POST', '/preview', 'READ'],
  ['POST', '/read', 'READ'],
  ['POST', '/accounts/a/chats/b/messages/c/media', 'READ'],
  ['POST', '/accounts/a/connect', 'UPDATE'],
  ['POST', '/accounts/a/disconnect', 'UPDATE'],
  ['POST', '/accounts/a/sync', 'UPDATE'],
  ['POST', '/session/start', 'UPDATE'],
  ['POST', '/accounts/a/send', 'CREATE'],
  ['POST', '/accounts/a/uploads', 'CREATE'],
])('maps %s %s to %s', (method, path, action) => {
  expect(leafFeatureAction(method, path)).toBe(action);
});

it('covers work order aliases, task work endpoints, WhatsApp contacts and planned routes', () => {
  expect(leafRouteRequirements('GET', '/work/orders/1/2')[0].feature).toBe(
    PermissionTypes.LEAF_WORK_ORDERS,
  );
  expect(leafRouteRequirements('PUT', '/work-orders/1/2/assignees')[0].actions).toEqual(['UPDATE']);
  expect(leafRouteRequirements('POST', '/work/sync/captured-orders')[0].feature).toBe(
    PermissionTypes.LEAF_WORK_ORDERS,
  );
  expect(leafRouteRequirements('GET', '/work/orders/1/2')).toEqual([
    { feature: PermissionTypes.LEAF_WORK_ORDERS, actions: ['READ'] },
    { feature: PermissionTypes.LEAF_TASKS, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('GET', '/work/conversations/c/related')[0].feature).toBe(
    PermissionTypes.LEAF_TASKS,
  );
  expect(leafRouteRequirements('GET', '/whatsapp/accounts/a/contacts')).toEqual([
    { feature: PermissionTypes.LEAF_WHATSAPP, actions: ['READ'] },
    { feature: PermissionTypes.LEAF_CONTACTS, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('GET', '/whatsapp/approved-replies')).toEqual([
    { feature: PermissionTypes.LEAF_WHATSAPP, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('POST', '/contacts/personal/duplicate-check')).toEqual([
    { feature: PermissionTypes.LEAF_CONTACTS, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('GET', '/calendar')[0].feature).toBe(PermissionTypes.LEAF_CALENDAR);
  expect(leafRouteRequirements('GET', '/email')[0].feature).toBe(PermissionTypes.LEAF_EMAIL);
  expect(leafRouteRequirements('POST', '/email/private/connect')).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('POST', '/email/private/session-tickets')).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('GET', '/email/private/mailboxes')).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('GET', '/email/private/status')).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('POST', '/email/private/read')).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
  expect(leafRouteRequirements('POST', '/voice/admission')).toEqual([
    { feature: PermissionTypes.LEAF_VOICE, actions: ['CREATE'] },
  ]);
  expect(
    leafRouteRequirements('POST', '/voice/admission/00000000-0000-4000-8000-000000000000/close'),
  ).toEqual([]);
  expect(leafRouteRequirements('POST', '/login')).toEqual([]);
  expect(() => leafRouteRequirements('OPTIONS', '/whatsapp')).toThrow(LeafFeatureError);
});

it('applies the outer gate before a handler or scope lookup', async () => {
  const app = express();
  const getRoleByName = jest.fn(async () => role({}));
  const context = jest.fn();
  app.use('/leaf', createLeafFeatureRouteGate(auth, { getRoleByName }), (_req, res) => {
    context();
    res.json({ success: true });
  });
  for (const path of [
    '/work/tasks',
    '/work/orders/1/2',
    '/work/system/orders/764/971/tasks',
    '/work-orders/1',
    '/whatsapp/accounts',
    '/contacts/groups/1',
    '/WoRk/Tasks',
    '/WHATSAPP/accounts',
    '/CONTACTS/groups/1',
  ]) {
    expect((await request(app).get(`/leaf${path}`)).status).toBe(403);
  }
  expect(context).not.toHaveBeenCalled();
});

it('allows private email sign-in tickets with USE and READ without requiring CREATE', async () => {
  const app = express();
  const getRoleByName = jest.fn(async () =>
    role({
      [PermissionTypes.LEAF_EMAIL]: {
        USE: true,
        READ: true,
        CREATE: false,
        UPDATE: false,
        DELETE: false,
      },
    }),
  );
  app.use('/leaf', createLeafFeatureRouteGate(auth, { getRoleByName }), (_req, res) => {
    res.sendStatus(204);
  });

  const result = await request(app).post('/leaf/email/private/session-tickets');

  expect(result.status).toBe(204);
  expect(getRoleByName).toHaveBeenCalledTimes(1);
});

it.each([
  ['USE', { USE: false, READ: true, CREATE: false, UPDATE: false, DELETE: false }],
  ['READ', { USE: true, READ: false, CREATE: false, UPDATE: false, DELETE: false }],
])(
  'denies private email sign-in tickets when %s is absent',
  async (_permission, emailPermissions) => {
    const app = express();
    const getRoleByName = jest.fn(async () =>
      role({ [PermissionTypes.LEAF_EMAIL]: emailPermissions }),
    );
    app.use('/leaf', createLeafFeatureRouteGate(auth, { getRoleByName }), (_req, res) => {
      res.sendStatus(204);
    });

    const result = await request(app).post('/leaf/email/private/session-tickets');

    expect(result.status).toBe(403);
    expect(getRoleByName).toHaveBeenCalledTimes(1);
  },
);

it('authenticates once across outer/child mounts and reauthenticates a changed principal', async () => {
  const app = express();
  const verify = jest.fn(auth);
  const requireAuth = createLeafRequestAuth(verify);
  const changePrincipal: RequestHandler = (req, _res, next) => {
    req.user = { id: 'different-principal', role: 'TEST' } as IUser;
    next();
  };
  const respond: RequestHandler = (_req, res) => {
    res.sendStatus(200);
  };
  app.use(requireAuth, requireAuth, changePrincipal, requireAuth, respond);
  expect((await request(app).get('/')).status).toBe(200);
  expect(verify).toHaveBeenCalledTimes(2);
});

it.each([
  ['get_ai_task_details', PermissionTypes.LEAF_TASKS, 'READ'],
  ['update_ai_task', PermissionTypes.LEAF_TASKS, 'UPDATE'],
  ['update_ai_subtask', PermissionTypes.LEAF_TASKS, 'UPDATE'],
  ['get_work_orders', PermissionTypes.LEAF_WORK_ORDERS, 'READ'],
  ['create_work_order', PermissionTypes.LEAF_WORK_ORDERS, 'CREATE'],
  ['assign_work_order_assignees', PermissionTypes.LEAF_WORK_ORDERS, 'UPDATE'],
  ['get_users_by_group', PermissionTypes.LEAF_CONTACTS, 'READ'],
])('gates remote %s before execution', async (remote, feature, action) => {
  const authorize = jest.fn(async () => {
    throw new LeafFeatureError('LEAF_FEATURE_DENIED', 403);
  });
  const business = jest.fn();
  await expect(
    (async () => {
      await authorizeLeafRemoteTool(authorize, remote);
      business();
    })(),
  ).rejects.toMatchObject({ status: 403 });
  expect(authorize).toHaveBeenCalledWith(feature, action);
  expect(business).not.toHaveBeenCalled();
});

it.each(['create_facility_booking', 'update_facility_booking'])(
  'leaves existing amenities tool %s to its independent LEAF authority',
  async (remote) => {
    const authorize = jest.fn(async () => undefined);
    await authorizeLeafRemoteTool(authorize, remote);
    expect(authorize).not.toHaveBeenCalled();
  },
);

it('denies an unclassified remote tool instead of assigning it a feature by guess', async () => {
  await expect(
    authorizeLeafRemoteTool(async () => undefined, 'unclassified_task_write'),
  ).rejects.toMatchObject({ code: 'LEAF_TOOL_FEATURE_POLICY_REQUIRED', status: 403 });
});

it('classifies every tool in the actual checked-in PMS catalog without guessed task write names', async () => {
  const authorize = jest.fn(async () => undefined);
  for (const definition of pmsCatalog)
    await expect(authorizeLeafRemoteTool(authorize, definition.name)).resolves.toBeUndefined();
  expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_TASKS, 'READ');
  expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_TASKS, 'UPDATE');
  expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_WORK_ORDERS, 'CREATE');
  expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_WORK_ORDERS, 'UPDATE');
});

it.each([
  '/email/private/source-references',
  '/email/private/source-detail',
  '/email/private/source-attachments',
  '/email/private/drafts/manual/receipts',
])('authorizes read-only private preview POST %s through outer and feature gates', async (path) => {
  for (const permission of ['allowed', 'no-use', 'no-read']) {
    const getRoleByName = jest.fn(async () =>
      role({
        [PermissionTypes.LEAF_EMAIL]: {
          USE: permission !== 'no-use',
          READ: permission !== 'no-read',
          CREATE: false,
          UPDATE: false,
          DELETE: false,
        },
      }),
    );
    const app = express();
    const handler = jest.fn((_req, res) => res.sendStatus(204));
    app.use(
      auth,
      createLeafFeatureRouteGate(auth, { getRoleByName }),
      createLeafFeatureMiddleware({ getRoleByName }, PermissionTypes.LEAF_EMAIL),
      handler,
    );
    const result = await request(app).post(path);
    expect(result.status).toBe(permission === 'allowed' ? 204 : 403);
    expect(handler).toHaveBeenCalledTimes(permission === 'allowed' ? 1 : 0);
  }
});

it.each([
  '/email/private/send',
  '/email/private/drafts',
  '/email/private/source-detail/extra',
  '/work/source-detail',
])('does not classify unrelated or write POST %s as Email preview READ', (path) => {
  expect(leafFeatureAction('POST', path)).toBe('CREATE');
});

it.each([
  ['POST', '/email/private/drafts/manual/review'],
  ['POST', '/email/private/drafts/manual/send'],
  ['POST', '/email/private/drafts/preview/review'],
  ['PATCH', `/email/private/mailboxes/${'a'.repeat(24)}/review-mode`],
])('allows only the explicit scoped Email entry %s %s through the read gate', (method, path) => {
  expect(leafRouteRequirements(method, path)).toEqual([
    { feature: PermissionTypes.LEAF_EMAIL, actions: ['READ'] },
  ]);
});

it.each([
  ['GET', '/matters/personal'],
  ['GET', '/matters/project/00000000-0000-4000-8000-000000000000'],
  ['HEAD', '/matters/project'],
])('requires Matter READ for %s %s', (method, path) => {
  expect(leafRouteRequirements(method, path)).toEqual([
    { feature: PermissionTypes.LEAF_MATTER, actions: ['READ'] },
  ]);
});

it.each([
  ['POST', '/matters/project'],
  ['GET', '/matters/project/unknown'],
  ['DELETE', '/matters/personal/00000000-0000-4000-8000-000000000000'],
])('rejects unsupported Matter route %s %s', (method, path) => {
  expect(() => leafRouteRequirements(method, path)).toThrow(LeafFeatureError);
});
