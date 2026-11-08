jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import mongoose, { Types, Model } from 'mongoose';
import express from 'express';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@librechat/data-schemas';
import {
  ResourceType,
  PrincipalType,
  PrincipalModel,
  AccessRoleIds,
  PermissionBits,
} from 'librechat-data-provider';
import type { Request, Response, NextFunction } from 'express';
import type { IAclEntry, ISharedLink } from '@librechat/data-schemas';
import { AccessControlService } from '~/acl/accessControlService';
import { createSharedLinkAccessMiddleware } from './access';
import { createSharedFileRevalidationMiddleware } from './http';

let mongoServer: MongoMemoryServer;
let AclEntry: Model<IAclEntry>;
let SharedLink: Model<ISharedLink>;
let aclService: AccessControlService;
let canAccessSharedLink: ReturnType<typeof createSharedLinkAccessMiddleware>;

const userId = new Types.ObjectId();
const mockGetUserPrincipals = jest.fn();

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  const methods = createMethods(mongoose);
  await methods.seedDefaultRoles();
  AclEntry = mongoose.models.AclEntry as Model<IAclEntry>;
  SharedLink = mongoose.models.SharedLink as Model<ISharedLink>;

  aclService = new AccessControlService(mongoose);
  const originalMethods = aclService['_dbMethods'];
  aclService['_dbMethods'] = {
    ...originalMethods,
    getUserPrincipals: mockGetUserPrincipals,
  };

  canAccessSharedLink = createSharedLinkAccessMiddleware({ mongoose, aclService });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await AclEntry.deleteMany({});
  await SharedLink.deleteMany({});
  mockGetUserPrincipals.mockReset();
  delete process.env.ALLOW_SHARED_LINKS_PUBLIC;
  delete process.env.SHARED_LINKS_AUTO_MIGRATE;
});

function createReq(overrides: Record<string, unknown> = {}): Request {
  return { params: {}, user: undefined, ...overrides } as unknown as Request;
}

function createRes(): Response & { _status: number; _json: unknown } {
  const res = {
    _status: 0,
    _json: null as unknown,
    status(code: number) {
      res._status = code;
      return res;
    },
    json(body: unknown) {
      res._json = body;
      return res;
    },
    end() {
      return res;
    },
  };
  return res as unknown as Response & { _status: number; _json: unknown };
}

async function createTestLink(overrides: Partial<ISharedLink> = {}) {
  return SharedLink.create({
    shareId: `share-${Date.now()}-${Math.random()}`,
    conversationId: 'convo1',
    user: userId.toString(),
    messages: [],
    ...overrides,
  });
}

async function grantPublicViewer(resourceId: Types.ObjectId) {
  await aclService.grantPermission({
    principalType: PrincipalType.PUBLIC,
    principalId: null,
    resourceType: ResourceType.SHARED_LINK,
    resourceId,
    accessRoleId: AccessRoleIds.SHARED_LINK_VIEWER,
    grantedBy: userId,
  });
}

async function grantUserViewer(resourceId: Types.ObjectId, uid: Types.ObjectId) {
  await aclService.grantPermission({
    principalType: PrincipalType.USER,
    principalId: uid,
    resourceType: ResourceType.SHARED_LINK,
    resourceId,
    accessRoleId: AccessRoleIds.SHARED_LINK_VIEWER,
    grantedBy: userId,
  });
}

async function grantTenantUserViewer(resourceId: Types.ObjectId, uid: Types.ObjectId) {
  await new AclEntry({
    principalType: PrincipalType.USER,
    principalModel: PrincipalModel.USER,
    principalId: uid,
    resourceType: ResourceType.SHARED_LINK,
    resourceId,
    permBits: PermissionBits.VIEW,
    grantedBy: userId,
  }).save();
}

/**
 * Inserts a ROLE VIEW grant directly (bypassing the role-name lookup, which is
 * tenant-scoped and would miss the globally seeded roles under a tenant context).
 * Inherits the caller's tenant context so the entry is tenant-scoped on save.
 */
async function grantRoleViewer(resourceId: Types.ObjectId, role: string) {
  await new AclEntry({
    principalType: PrincipalType.ROLE,
    principalModel: PrincipalModel.ROLE,
    principalId: role,
    resourceType: ResourceType.SHARED_LINK,
    resourceId,
    permBits: PermissionBits.VIEW,
    grantedBy: userId,
  }).save();
}

/** Mirrors getUserPrincipals: a ROLE principal is only added when a role is supplied. */
function mockPrincipalsWithRole(viewer: Types.ObjectId) {
  mockGetUserPrincipals.mockImplementation(({ role }: { role?: string | null }) =>
    Promise.resolve([
      { principalType: PrincipalType.USER, principalId: viewer },
      ...(role ? [{ principalType: PrincipalType.ROLE, principalId: role }] : []),
    ]),
  );
}

describe('canAccessSharedLink', () => {
  describe('fresh file access', () => {
    test.each(['none', 'role', 'private'])(
      'checks file delivery when access change is %s',
      async (revocation) => {
        const viewer = new Types.ObjectId();
        const User = mongoose.models.User;
        const Conversation = mongoose.models.Conversation;
        await User.collection.insertOne({
          _id: viewer,
          email: `${viewer}@example.test`,
          role: 'USER',
          tenantId: 'tenant-a',
        });
        const snapshot = { file_id: 'file-1', filepath: '/synthetic', bytes: 4 };
        const conversationId = `synthetic-${viewer}`;
        try {
          const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
            const row = await createTestLink({ conversationId, fileSnapshots: [snapshot] });
            await Conversation.create({
              conversationId: row.conversationId,
              user: userId.toString(),
              tenantId: 'tenant-a',
              endpoint: 'openAI',
            });
            await grantRoleViewer(row._id, 'USER');
            return row;
          });
          const methods = createMethods(mongoose);
          const fresh = createSharedLinkAccessMiddleware({ mongoose, freshPrincipals: true });
          const app = express();
          app.use((_req, _res, next) => tenantStorage.run({ tenantId: 'tenant-a' }, () => next()));
          app.get(
            '/:shareId/:file_id',
            (req, _res, next) => {
              Object.assign(req, {
                user: { id: viewer.toString(), role: 'USER', tenantId: 'tenant-a' },
                shareFile: snapshot,
              });
              next();
            },
            fresh,
            async (_req, _res, next) => {
              if (revocation === 'role') {
                await User.collection.updateOne({ _id: viewer }, { $set: { role: 'OTHER' } });
              } else if (revocation === 'private') {
                await Conversation.collection.updateOne(
                  { conversationId: link.conversationId, user: userId.toString() },
                  { $set: { privateEmailProtected: true } },
                );
              }
              next();
            },
            fresh,
            createSharedFileRevalidationMiddleware({
              getSharedLinkFile: methods.getSharedLinkFile,
            }),
            (_req, res) => {
              res.send('synthetic bytes');
            },
          );
          const response = await request(app).get(`/${link.shareId}/file-1`);
          if (revocation === 'none') {
            expect(response.status).toBe(200);
            expect(response.text).toBe('synthetic bytes');
          } else {
            expect(response.status).toBe(revocation === 'role' ? 403 : 404);
            expect(response.text).not.toContain('synthetic bytes');
          }
        } finally {
          await User.collection.deleteOne({ _id: viewer });
          await Conversation.collection.deleteOne({
            user: userId.toString(),
            tenantId: 'tenant-a',
            conversationId,
          });
        }
      },
    );

    test('preserves anonymous public access when public sharing is enabled', async () => {
      const link = await createTestLink();
      await grantPublicViewer(link._id);
      process.env.ALLOW_SHARED_LINKS_PUBLIC = 'true';
      const fresh = createSharedLinkAccessMiddleware({ mongoose, freshPrincipals: true });
      const next = jest.fn();
      await fresh(createReq({ params: { shareId: link.shareId } }), createRes(), next);
      expect(next).toHaveBeenCalled();
    });

    test('fails closed without leaking diagnostics when fresh user lookup fails', async () => {
      const link = await createTestLink();
      const fresh = createSharedLinkAccessMiddleware({ mongoose, freshPrincipals: true });
      const spy = jest.spyOn(mongoose.models.User, 'findById').mockImplementationOnce(() => {
        throw new Error('synthetic internal diagnostic');
      });
      try {
        const response = createRes();
        const next = jest.fn();
        await fresh(
          createReq({ params: { shareId: link.shareId }, user: { id: userId.toString() } }),
          response,
          next,
        );
        expect(response._status).toBe(503);
        expect(JSON.stringify(response._json)).not.toContain('synthetic internal diagnostic');
        expect(next).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test('rechecks the stored role instead of using the request role', async () => {
      const viewer = new Types.ObjectId();
      const User = mongoose.models.User;
      await User.collection.insertOne({
        _id: viewer,
        email: `${viewer}@example.test`,
        role: 'USER',
        tenantId: 'tenant-a',
      });
      try {
        const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
          const row = await createTestLink();
          await grantRoleViewer(row._id, 'USER');
          return row;
        });
        const fresh = createSharedLinkAccessMiddleware({ mongoose, freshPrincipals: true });
        const req = createReq({
          params: { shareId: link.shareId },
          user: { id: viewer.toString(), role: 'USER', tenantId: 'tenant-a' },
        });
        const before = jest.fn();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, createRes(), before as unknown as NextFunction),
        );
        expect(before).toHaveBeenCalled();
        await User.collection.updateOne({ _id: viewer }, { $set: { role: 'OTHER' } });
        const after = jest.fn();
        const response = createRes();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, response, after as unknown as NextFunction),
        );
        expect(after).not.toHaveBeenCalled();
        expect(response._status).toBe(403);
        await User.collection.updateOne(
          { _id: viewer },
          { $set: { role: 'USER', tenantId: 'tenant-b' } },
        );
        const crossTenant = jest.fn();
        const crossResponse = createRes();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, crossResponse, crossTenant as unknown as NextFunction),
        );
        expect(crossTenant).not.toHaveBeenCalled();
        expect(crossResponse._status).toBe(403);
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          grantTenantUserViewer(link._id, viewer),
        );
        const rawGrant = await AclEntry.collection.findOne({
          resourceId: link._id,
          principalType: PrincipalType.USER,
          principalId: viewer,
        });
        expect(rawGrant).not.toBeNull();
        const freshMethods = createMethods(mongoose);
        const directPermission = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
          const principals = await freshMethods.getUserPrincipals({ userId: viewer, role: null });
          return freshMethods.hasPermission(
            principals,
            ResourceType.SHARED_LINK,
            link._id,
            PermissionBits.VIEW,
          );
        });
        expect(directPermission).toBe(true);
        const direct = jest.fn();
        const directResponse = createRes();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, directResponse, direct as unknown as NextFunction),
        );
        expect(directResponse._status).toBe(0);
        expect(direct).toHaveBeenCalled();
      } finally {
        await User.collection.deleteOne({ _id: viewer });
      }
    });

    test('rechecks group membership from Mongo on the same request', async () => {
      const viewer = new Types.ObjectId();
      const group = new Types.ObjectId();
      const User = mongoose.models.User;
      const Group = mongoose.models.Group;
      await User.collection.insertOne({
        _id: viewer,
        email: `${viewer}@example.test`,
        role: 'USER',
        tenantId: 'tenant-a',
      });
      await Group.collection.insertOne({
        _id: group,
        tenantId: 'tenant-a',
        memberIds: [viewer.toString()],
      });
      try {
        const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
          const row = await createTestLink();
          await new AclEntry({
            principalType: PrincipalType.GROUP,
            principalModel: PrincipalModel.GROUP,
            principalId: group,
            resourceType: ResourceType.SHARED_LINK,
            resourceId: row._id,
            permBits: PermissionBits.VIEW,
          }).save();
          return row;
        });
        const fresh = createSharedLinkAccessMiddleware({ mongoose, freshPrincipals: true });
        const req = createReq({
          params: { shareId: link.shareId },
          user: { id: viewer.toString(), role: 'USER', tenantId: 'tenant-a' },
        });
        const before = jest.fn();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, createRes(), before as unknown as NextFunction),
        );
        expect(before).toHaveBeenCalled();
        await Group.collection.updateOne({ _id: group }, { $set: { memberIds: [] } });
        const after = jest.fn();
        const response = createRes();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, response, after as unknown as NextFunction),
        );
        expect(after).not.toHaveBeenCalled();
        expect(response._status).toBe(403);
        await User.collection.updateOne(
          { _id: viewer },
          { $set: { tenantId: 'tenant-b', idOnTheSource: 'external-member' } },
        );
        await Group.collection.updateOne(
          { _id: group },
          { $set: { memberIds: ['external-member'] } },
        );
        const crossTenant = jest.fn();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, createRes(), crossTenant as unknown as NextFunction),
        );
        expect(crossTenant).toHaveBeenCalled();
        await Group.collection.updateOne({ _id: group }, { $set: { memberIds: [] } });
        const revoked = jest.fn();
        const revokedResponse = createRes();
        await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
          fresh(req, revokedResponse, revoked as unknown as NextFunction),
        );
        expect(revoked).not.toHaveBeenCalled();
        expect(revokedResponse._status).toBe(403);
      } finally {
        await Promise.all([
          User.collection.deleteOne({ _id: viewer }),
          Group.collection.deleteOne({ _id: group }),
        ]);
      }
    });
  });

  describe('input validation', () => {
    test('returns 400 when shareId is missing', async () => {
      const req = createReq({ params: {} });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);
      expect(res._status).toBe(400);
      expect(next).not.toHaveBeenCalled();
    });

    test('returns 404 when share does not exist', async () => {
      const req = createReq({ params: { shareId: 'nonexistent' } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);
      expect(res._status).toBe(404);
      expect(next).not.toHaveBeenCalled();
    });

    test('returns 404 when share is expired but ACL still exists', async () => {
      const link = await createTestLink({ expiredAt: new Date('2020-01-01T00:00:00.000Z') });
      await grantPublicViewer(link._id);
      process.env.ALLOW_SHARED_LINKS_PUBLIC = 'true';

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(res._status).toBe(404);
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('public links', () => {
    test('calls next() for anonymous access when ALLOW_SHARED_LINKS_PUBLIC is true', async () => {
      const link = await createTestLink();
      await grantPublicViewer(link._id);
      process.env.ALLOW_SHARED_LINKS_PUBLIC = 'true';

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(next).toHaveBeenCalled();
      expect(req).toMatchObject({
        shareResourceId: link._id.toString(),
        shareConversationId: 'convo1',
        shareOwnerId: userId.toString(),
      });
    });

    test('returns 401 for anonymous access when ALLOW_SHARED_LINKS_PUBLIC is not set', async () => {
      const link = await createTestLink();
      await grantPublicViewer(link._id);

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(res._status).toBe(401);
      expect(next).not.toHaveBeenCalled();
    });

    test('calls next() for authenticated access to public link even without ALLOW_SHARED_LINKS_PUBLIC', async () => {
      const link = await createTestLink();
      await grantPublicViewer(link._id);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: userId.toString(), _id: userId },
      });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(next).toHaveBeenCalled();
      expect((req as unknown as Record<string, unknown>).shareResourceId).toBe(link._id.toString());
    });
  });

  describe('private links', () => {
    test('returns 401 for unauthenticated user', async () => {
      const link = await createTestLink();

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(res._status).toBe(401);
      expect(next).not.toHaveBeenCalled();
    });

    test('returns 403 for authenticated user without ACL entry', async () => {
      const link = await createTestLink();
      const otherUser = new Types.ObjectId();

      mockGetUserPrincipals.mockResolvedValue([
        { principalType: PrincipalType.USER, principalId: otherUser },
      ]);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: otherUser.toString(), _id: otherUser, role: 'USER' },
      });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(res._status).toBe(403);
      expect(res._json).toBeNull();
      expect(next).not.toHaveBeenCalled();
    });

    test('calls next() for authenticated user with ACL entry', async () => {
      const link = await createTestLink();
      const viewer = new Types.ObjectId();
      await grantUserViewer(link._id, viewer);

      mockGetUserPrincipals.mockResolvedValue([
        { principalType: PrincipalType.USER, principalId: viewer },
      ]);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER' },
      });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(next).toHaveBeenCalled();
      expect((req as unknown as Record<string, unknown>).shareResourceId).toBe(link._id.toString());
    });
  });

  describe('cross-tenant lookup', () => {
    test('exposes the share tenant after a cross-tenant user grant succeeds', async () => {
      const viewer = new Types.ObjectId();
      const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
        const tenantLink = await createTestLink();
        await grantTenantUserViewer(tenantLink._id, viewer);
        return tenantLink;
      });
      mockGetUserPrincipals.mockResolvedValue([
        { principalType: PrincipalType.USER, principalId: viewer },
      ]);
      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER', tenantId: 'tenant-b' },
      });
      const res = createRes();
      const next = jest.fn();

      await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
        canAccessSharedLink(req, res, next as unknown as NextFunction),
      );

      expect(next).toHaveBeenCalled();
      expect((req as unknown as Record<string, unknown>).shareTenantId).toBe('tenant-a');
      expect((req as unknown as Record<string, unknown>).shareResourceId).toBe(link._id.toString());
    });

    test('does not let a cross-tenant viewer role satisfy a ROLE ACL from another tenant', async () => {
      // Share owned by tenant-a, granted VIEW to role USER. A tenant-b viewer whose
      // own role is also USER must not inherit that grant: role principals are just
      // name strings, so the middleware suppresses the viewer's role for cross-tenant
      // views. getUserPrincipals is called with role: null, so no ROLE principal is
      // built and the tenant-a ROLE:USER grant never matches → 403.
      const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
        const tenantLink = await createTestLink();
        await grantRoleViewer(tenantLink._id, 'USER');
        return tenantLink;
      });
      const viewer = new Types.ObjectId();
      mockPrincipalsWithRole(viewer);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER', tenantId: 'tenant-b' },
      });
      const res = createRes();
      const next = jest.fn();
      await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
        canAccessSharedLink(req, res, next as unknown as NextFunction),
      );

      expect(next).not.toHaveBeenCalled();
      expect(res._status).toBe(403);
      expect(mockGetUserPrincipals).toHaveBeenCalledWith({
        userId: viewer.toString(),
        role: null,
      });
    });

    test('still honors a ROLE ACL for a same-tenant viewer with that role', async () => {
      // Same-tenant view: the viewer's role is trusted, so the tenant-a ROLE:USER
      // grant matches and access is allowed. Confirms the cross-tenant fix does not
      // break legitimate role-based sharing within a tenant.
      const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
        const tenantLink = await createTestLink();
        await grantRoleViewer(tenantLink._id, 'USER');
        return tenantLink;
      });
      const viewer = new Types.ObjectId();
      mockPrincipalsWithRole(viewer);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER', tenantId: 'tenant-a' },
      });
      const res = createRes();
      const next = jest.fn();
      await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
        canAccessSharedLink(req, res, next as unknown as NextFunction),
      );

      expect(next).toHaveBeenCalled();
      expect((req as unknown as Record<string, unknown>).shareResourceId).toBe(link._id.toString());
      expect(mockGetUserPrincipals).toHaveBeenCalledWith({
        userId: viewer.toString(),
        role: 'USER',
      });
    });

    test('honors a same-tenant ROLE grant when no ALS tenant context is set (cookie-auth file request)', async () => {
      // Share file routes (<img>/download) authenticate via optionalShareFileAuth,
      // which sets req.user from the refresh cookie but establishes no tenant ALS
      // context, so getTenantId() is undefined here. The comparison must use the
      // authenticated user's own tenantId, else a same-tenant viewer is wrongly denied
      // their ROLE grant. No tenantStorage.run wrapper mirrors the file route.
      const link = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
        const tenantLink = await createTestLink();
        await grantRoleViewer(tenantLink._id, 'USER');
        return tenantLink;
      });
      const viewer = new Types.ObjectId();
      mockPrincipalsWithRole(viewer);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER', tenantId: 'tenant-a' },
      });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(next).toHaveBeenCalled();
      expect((req as unknown as Record<string, unknown>).shareResourceId).toBe(link._id.toString());
      expect(mockGetUserPrincipals).toHaveBeenCalledWith({
        userId: viewer.toString(),
        role: 'USER',
      });
    });

    test('resolves a share owned by another tenant via system fallback, then enforces the ACL', async () => {
      // Share created under tenant-a; an authenticated viewer from tenant-b would
      // miss the tenant-scoped lookup and previously get a 404 before access could
      // be evaluated. The system fallback now resolves the share, and the ACL check
      // (run under the share's own tenant) denies the viewer who has no grant. A 403
      // rather than a 404 confirms the share was found cross-tenant but not authorized
      // — the fallback broadens the lookup, never the authorization.
      const link = await tenantStorage.run({ tenantId: 'tenant-a' }, () => createTestLink());
      const viewer = new Types.ObjectId();
      mockGetUserPrincipals.mockResolvedValue([
        { principalType: PrincipalType.USER, principalId: viewer },
      ]);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER' },
      });
      const res = createRes();
      const next = jest.fn();
      await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
        canAccessSharedLink(req, res, next as unknown as NextFunction),
      );

      expect(next).not.toHaveBeenCalled();
      expect(res._status).toBe(403);
      expect(res._status).not.toBe(404);
    });
  });

  describe('legacy link auto-migration', () => {
    async function createLegacyLink(isPublic: boolean) {
      const link = await createTestLink();
      // Inject isPublic directly into MongoDB to simulate a legacy document
      await mongoose.connection
        .db!.collection('sharedlinks')
        .updateOne({ _id: link._id }, { $set: { isPublic } });
      return link;
    }

    test('auto-migrates public legacy link and calls next()', async () => {
      const link = await createLegacyLink(true);
      process.env.ALLOW_SHARED_LINKS_PUBLIC = 'true';

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(next).toHaveBeenCalled();

      const entries = await AclEntry.find({ resourceId: link._id }).lean();
      const hasOwner = entries.some((e) => e.principalType === PrincipalType.USER);
      const hasPublic = entries.some((e) => e.principalType === PrincipalType.PUBLIC);
      expect(hasOwner).toBe(true);
      expect(hasPublic).toBe(true);

      const rawDoc = await mongoose.connection
        .db!.collection('sharedlinks')
        .findOne({ _id: link._id });
      expect(rawDoc).not.toHaveProperty('isPublic');
    });

    test('does not re-create PUBLIC after owner removes it', async () => {
      const link = await createLegacyLink(true);
      process.env.ALLOW_SHARED_LINKS_PUBLIC = 'true';

      const next1 = jest.fn();
      const req1 = createReq({ params: { shareId: link.shareId } });
      await canAccessSharedLink(req1, createRes(), next1 as unknown as NextFunction);

      await AclEntry.deleteMany({
        resourceId: link._id,
        principalType: PrincipalType.PUBLIC,
      });

      const next2 = jest.fn();
      const req2 = createReq({ params: { shareId: link.shareId } });
      const res2 = createRes();
      await canAccessSharedLink(req2, res2, next2 as unknown as NextFunction);

      const publicEntries = await AclEntry.find({
        resourceId: link._id,
        principalType: PrincipalType.PUBLIC,
      }).lean();
      expect(publicEntries).toHaveLength(0);
    });

    test('auto-migrates legacy link with isPublic: false — no PUBLIC grant', async () => {
      const link = await createLegacyLink(false);
      const viewer = new Types.ObjectId();
      await grantUserViewer(link._id, viewer);

      mockGetUserPrincipals.mockResolvedValue([
        { principalType: PrincipalType.USER, principalId: viewer },
      ]);

      const req = createReq({
        params: { shareId: link.shareId },
        user: { id: viewer.toString(), _id: viewer, role: 'USER' },
      });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      const publicEntries = await AclEntry.find({
        resourceId: link._id,
        principalType: PrincipalType.PUBLIC,
      }).lean();
      expect(publicEntries).toHaveLength(0);
    });

    test('returns 403 when auto-migration is disabled', async () => {
      const link = await createLegacyLink(true);
      process.env.SHARED_LINKS_AUTO_MIGRATE = 'false';

      const req = createReq({ params: { shareId: link.shareId } });
      const res = createRes();
      const next = jest.fn();
      await canAccessSharedLink(req, res, next as unknown as NextFunction);

      expect(res._status).toBe(403);
      expect(next).not.toHaveBeenCalled();
      expect((res._json as Record<string, string>).message).toContain('migration');
    });
  });
});
