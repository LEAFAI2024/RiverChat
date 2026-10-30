import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  tenantStorage,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';
import type { AdminRolesDeps } from './roles';
import { createAdminRolesHandlers } from './roles';

const byIdMethods = [
  'getRoleById',
  'updateRoleById',
  'renameRoleById',
  'listUsersByRoleId',
  'countRolesByNameInScope',
  'countUsersByRoleInScope',
  'countUsersByRoleId',
  'roleAllowsMemberScope',
] as const;
type RequiredRoleMethods = Pick<AdminRolesDeps, (typeof byIdMethods)[number]>;
type Methods = ReturnType<typeof createMethods> & RequiredRoleMethods;

/** Existing workspace declarations may precede the candidate role methods. */
function hasByIdMethods(value: ReturnType<typeof createMethods>): value is Methods {
  return byIdMethods.every((name) => typeof Reflect.get(value, name) === 'function');
}

/** HTTP and Mongo are real; authentication is an explicit synthetic fixture. */
describe('admin role by ID over HTTP and Mongo', () => {
  let mongo: MongoMemoryReplSet;
  let methods: Methods;
  let app: express.Express;
  const roleIds = {
    global: new mongoose.Types.ObjectId(),
    a: new mongoose.Types.ObjectId(),
    b: new mongoose.Types.ObjectId(),
    editor: new mongoose.Types.ObjectId(),
    admin: new mongoose.Types.ObjectId(),
  };
  const userIds = {
    a: new mongoose.Types.ObjectId(),
    b: new mongoose.Types.ObjectId(),
    admin: new mongoose.Types.ObjectId(),
  };
  const actor = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    const candidateMethods = createMethods(mongoose);
    if (!hasByIdMethods(candidateMethods)) {
      throw new Error('Candidate role-by-ID methods are unavailable');
    }
    methods = candidateMethods;
    const deps: AdminRolesDeps = {
      ...methods,
      invalidatePromptGroupAccessContext: async () => {},
    };
    const handlers = createAdminRolesHandlers(deps);
    const route =
      (
        handler: (req: ServerRequest, res: express.Response) => Promise<express.Response>,
      ): express.RequestHandler =>
      (req, res, next) => {
        void handler(req as ServerRequest, res).catch(next);
      };
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { _id: actor, id: actor.toString(), role: 'ADMIN', name: 'Synthetic admin' };
      const scope = req.header('x-synthetic-tenant') ?? SYSTEM_TENANT_ID;
      tenantStorage.run({ tenantId: scope, userId: actor.toString() }, next);
    });
    app.patch('/roles/by-id/:roleId/permissions', route(handlers.updateRolePermissionsById));
    app.get('/roles/by-id/:roleId/members', route(handlers.getRoleMembersById));
    app.post('/roles/by-id/:roleId/members', route(handlers.addRoleMemberById));
    app.delete('/roles/by-id/:roleId/members/:userId', route(handlers.removeRoleMemberById));
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
    const notebook = { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false };
    await mongoose.models.Role.collection.insertMany([
      { _id: roleIds.global, name: 'USER', permissions: { LEAF_NOTEBOOK: notebook } },
      { _id: roleIds.a, name: 'USER', tenantId: 'a', permissions: { LEAF_NOTEBOOK: notebook } },
      { _id: roleIds.b, name: 'USER', tenantId: 'b', permissions: { LEAF_NOTEBOOK: notebook } },
      { _id: roleIds.editor, name: 'EDITOR', tenantId: 'a', permissions: {} },
      { _id: roleIds.admin, name: 'ADMIN', tenantId: 'a', permissions: {} },
    ]);
    await mongoose.models.User.collection.insertMany([
      {
        _id: userIds.a,
        name: 'A',
        email: 'a@example.test',
        provider: 'local',
        role: 'USER',
        tenantId: 'a',
      },
      {
        _id: userIds.b,
        name: 'B',
        email: 'b@example.test',
        provider: 'local',
        role: 'USER',
        tenantId: 'b',
      },
      {
        _id: userIds.admin,
        name: 'Admin',
        email: 'admin@example.test',
        provider: 'local',
        role: 'ADMIN',
        tenantId: 'a',
      },
    ]);
  });

  it('updates tenant A permissions without changing global or tenant B and reads them in the user scope', async () => {
    const result = await request(app)
      .patch(`/roles/by-id/${roleIds.a}/permissions`)
      .send({ permissions: { LEAF_NOTEBOOK: { READ: false } } });
    expect(result.status).toBe(200);
    expect(result.body.role.permissions.LEAF_NOTEBOOK.READ).toBe(false);
    const [a, b, global] = await Promise.all([
      tenantStorage.run({ tenantId: 'a' }, () => methods.getRoleByName('USER')),
      tenantStorage.run({ tenantId: 'b' }, () => methods.getRoleByName('USER')),
      mongoose.models.Role.collection.findOne({ _id: roleIds.global }),
    ]);
    expect(a?.permissions.LEAF_NOTEBOOK?.READ).toBe(false);
    expect(b?.permissions.LEAF_NOTEBOOK?.READ).toBe(true);
    expect(global?.permissions.LEAF_NOTEBOOK.READ).toBe(true);
  });

  it('assigns and removes only the selected tenant member; rejects a member from another tenant', async () => {
    const path = `/roles/by-id/${roleIds.editor}/members`;
    expect((await request(app).post(path).send({ userId: userIds.b.toString() })).status).toBe(404);
    expect((await request(app).post(path).send({ userId: userIds.a.toString() })).status).toBe(200);
    const listed = await request(app).get(path);
    expect(listed.status).toBe(200);
    expect(listed.body.members.map((member: { userId: string }) => member.userId)).toEqual([
      userIds.a.toString(),
    ]);
    expect((await request(app).delete(`${path}/${userIds.a}`)).status).toBe(200);
    const [a, b] = await Promise.all([
      mongoose.models.User.collection.findOne({ _id: userIds.a }),
      mongoose.models.User.collection.findOne({ _id: userIds.b }),
    ]);
    expect(a?.role).toBe('USER');
    expect(b?.role).toBe('USER');
  });

  it('rejects cross-tenant role access and protects the last administrator', async () => {
    const permissions = await request(app)
      .patch(`/roles/by-id/${roleIds.a}/permissions`)
      .set('x-synthetic-tenant', 'b')
      .send({ permissions: { LEAF_NOTEBOOK: { READ: false } } });
    expect(permissions.status).toBe(404);
    const removal = await request(app).delete(
      `/roles/by-id/${roleIds.admin}/members/${userIds.admin}`,
    );
    expect(removal.status).toBe(400);
    expect((await mongoose.models.User.collection.findOne({ _id: userIds.admin }))?.role).toBe(
      'ADMIN',
    );
    expect(
      (await mongoose.models.Role.collection.findOne({ _id: roleIds.a }))?.permissions.LEAF_NOTEBOOK
        .READ,
    ).toBe(true);
  });
  it('manages canonical members across mapped base and tenant while isolating other tenants', async () => {
    const baseUserId = new mongoose.Types.ObjectId();
    await mongoose.models.User.collection.insertOne({
      _id: baseUserId,
      name: 'Base',
      email: 'base@example.test',
      provider: 'local',
      role: 'USER',
    });
    const mappedMethods = createMethods(mongoose, {
      getUserRoleDirectory: async () => ({ tenantId: 'a', includeLegacyUnscoped: true }),
    });
    if (!hasByIdMethods(mappedMethods)) throw new Error('Missing role methods');
    const handlers = createAdminRolesHandlers({
      ...mappedMethods,
      invalidatePromptGroupAccessContext: async () => {},
    });
    const mappedApp = express();
    mappedApp.use(express.json());
    mappedApp.use((req, _res, next) => {
      req.user = { _id: actor, id: actor.toString(), role: 'ADMIN' };
      tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, next);
    });
    const bind =
      (
        handler: (req: ServerRequest, res: express.Response) => Promise<express.Response>,
      ): express.RequestHandler =>
      (req, res, next) => {
        void handler(req as ServerRequest, res).catch(next);
      };
    mappedApp.get('/roles/:roleId/members', bind(handlers.getRoleMembersById));
    mappedApp.post('/roles/:roleId/members', bind(handlers.addRoleMemberById));
    mappedApp.delete('/roles/:roleId/members/:userId', bind(handlers.removeRoleMemberById));
    const users = await request(mappedApp).get(`/roles/${roleIds.a}/members`);
    expect(users.status).toBe(200);
    expect(users.body.members.map((member: { userId: string }) => member.userId).sort()).toEqual(
      [userIds.a.toString(), baseUserId.toString()].sort(),
    );
    expect(users.body.total).toBe(2);
    expect(
      (
        await request(mappedApp)
          .post(`/roles/${roleIds.admin}/members`)
          .send({ userId: userIds.b.toString() })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(mappedApp)
          .post(`/roles/${roleIds.admin}/members`)
          .send({ userId: baseUserId.toString() })
      ).status,
    ).toBe(200);
    expect(
      (await request(mappedApp).delete(`/roles/${roleIds.admin}/members/${baseUserId}`)).status,
    ).toBe(400);
    expect((await mongoose.models.User.collection.findOne({ _id: baseUserId }))?.role).toBe(
      'ADMIN',
    );
  });
});
