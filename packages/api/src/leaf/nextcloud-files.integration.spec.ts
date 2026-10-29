jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));

import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { lookup } from 'node:dns/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { NextFunction, Request, Response } from 'express';
import type { NextcloudFilesDeps } from './nextcloud-files';
import { createNextcloudFilesHandlers } from './nextcloud-files';

describe('Nextcloud Files isolated resource integration', () => {
  let mongo: MongoMemoryServer;
  let database: typeof mongoose;
  let resourceModel: ReturnType<typeof createModels>['NextcloudFileResource'];
  let methods: ReturnType<typeof createMethods>;
  const actorId = new mongoose.Types.ObjectId().toString();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    database = new mongoose.Mongoose();
    await database.connect(mongo.getUri());
    resourceModel = createModels(database).NextcloudFileResource;
    await resourceModel.init();
    methods = createMethods(database);
  }, 120_000);

  afterAll(async () => {
    try {
      if (database) await database.disconnect();
    } finally {
      if (mongo) await mongo.stop();
    }
  });

  beforeEach(async () => {
    await resourceModel.deleteMany({});
    jest.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
  });

  async function createResource(tenantId: string, projectId = '764') {
    return methods.createNextcloudFileResource({
      tenantId,
      projectId,
      serverUrl: 'https://files.example.com',
      displayName: 'Test documents',
      username: 'test-service',
      encryptedAppPassword: 'test-ciphertext',
      rootPath: '/Shared',
      active: true,
      revision: 1,
      createdBy: actorId,
      updatedBy: actorId,
    });
  }

  function setup(options: { tenantId?: string; role?: string; member?: boolean } = {}) {
    const fetcher = jest.fn().mockResolvedValue(
      new globalThis.Response('isolated file content', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      }),
    );
    const findResource = jest.fn(methods.findNextcloudFileResourceForProject);
    const isProjectMember = jest.fn().mockResolvedValue(options.member ?? true);
    const decryptSecret = jest.fn().mockReturnValue('test-password');
    const deps: NextcloudFilesDeps = {
      withTenantContext: (_tenantId, next) => next(),
      getRoleByName: async (role) => ({
        permissions: {
          [PermissionTypes.NEXTCLOUD_FILES]: {
            [Permissions.USE]: role === 'reader' || role === 'use-only',
            [Permissions.READ]: role === 'reader' || role === 'read-only',
          },
        },
      }),
      findNextcloudFileResourceForProject: findResource,
      isProjectMember,
      decryptSecret,
      getConfig: async () => ({
        requestTimeoutMs: 5000,
        maxDirectoryResponseBytes: 1024,
        maxFileBytes: 1024,
        allowedAddresses: [],
      }),
      fetcher: Object.assign(fetcher, { preconnect: jest.fn() }),
      logError: jest.fn(),
    };
    const handlers = createNextcloudFilesHandlers(deps);
    const app = express();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, {
        user: { _id: actorId, tenantId: options.tenantId, role: options.role },
      });
      next();
    });
    app.get(
      '/file',
      handlers.noStore,
      async (req, res, next) => {
        await handlers.tenantContext(req, res, next);
      },
      async (req, res, next) => {
        await handlers.checkReadAccess(req, res, next);
      },
      async (req, res) => {
        await handlers.readFile(req, res);
      },
    );
    return { app, fetcher, findResource, isProjectMember, decryptSecret };
  }

  it('reads a same-tenant Project resource through the real database method', async () => {
    const resource = await createResource('tenant-a');
    const context = setup({ tenantId: 'tenant-a', role: 'reader' });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', resourceId: resource.id, path: 'report.txt' });

    expect(response.status).toBe(200);
    expect(response.text).toBe('isolated file content');
    expect(context.isProjectMember).toHaveBeenCalledWith(
      expect.anything(),
      'tenant-a',
      '764',
      actorId,
    );
    expect(context.findResource).toHaveBeenCalledWith('tenant-a', '764');
    expect(context.decryptSecret).toHaveBeenCalledWith('test-ciphertext');
    expect(context.fetcher).toHaveBeenCalledTimes(1);
    expect(context.fetcher.mock.calls[0][0].toString()).toBe(
      'https://files.example.com/remote.php/dav/files/test-service/Shared/report.txt',
    );
  });

  it('does not resolve another tenant resource or call the provider', async () => {
    const resource = await createResource('tenant-a');
    const context = setup({ tenantId: 'tenant-b', role: 'reader' });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', resourceId: resource.id, path: 'report.txt' });

    expect(response.status).toBe(404);
    expect(response.body.error_code).toBe('NEXTCLOUD_FILES_RESOURCE_UNASSIGNED');
    expect(context.findResource).toHaveBeenCalledWith('tenant-b', '764');
    expect(context.decryptSecret).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects another Project resource ID within the same tenant', async () => {
    const otherProjectResource = await createResource('tenant-a', '765');
    const assignedResource = await createResource('tenant-a', '764');
    const context = setup({ tenantId: 'tenant-a', role: 'reader' });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', resourceId: otherProjectResource.id, path: 'report.txt' });

    expect(response.status).toBe(409);
    expect(response.body.error_code).toBe('NEXTCLOUD_FILES_RESOURCE_CHANGED');
    expect(context.findResource).toHaveBeenCalledWith('tenant-a', '764');
    expect(assignedResource.id).not.toBe(otherProjectResource.id);
    expect(context.decryptSecret).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('does not resolve an inactive Project resource', async () => {
    const resource = await createResource('tenant-a');
    const updated = await methods.updateNextcloudFileResource({
      id: resource.id,
      tenantId: 'tenant-a',
      expectedRevision: resource.revision,
      updatedBy: actorId,
      fields: { active: false },
    });
    expect(updated?.active).toBe(false);
    const context = setup({ tenantId: 'tenant-a', role: 'reader' });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', resourceId: resource.id, path: 'report.txt' });

    expect(response.status).toBe(404);
    expect(response.body.error_code).toBe('NEXTCLOUD_FILES_RESOURCE_UNASSIGNED');
    expect(context.findResource).toHaveBeenCalledWith('tenant-a', '764');
    expect(context.decryptSecret).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it('rejects a missing resource ID before membership or resource lookup', async () => {
    await createResource('tenant-a');
    const context = setup({ tenantId: 'tenant-a', role: 'reader' });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', path: 'report.txt' });

    expect(response.status).toBe(400);
    expect(response.body.error_code).toBe('NEXTCLOUD_FILES_RESOURCE_REQUIRED');
    expect(context.isProjectMember).not.toHaveBeenCalled();
    expect(context.findResource).not.toHaveBeenCalled();
    expect(context.decryptSecret).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it.each(['use-only', 'read-only'])(
    'denies role %s when one required permission is missing',
    async (role) => {
      const resource = await createResource('tenant-a');
      const context = setup({ tenantId: 'tenant-a', role });

      const response = await request(context.app)
        .get('/file')
        .query({ projectId: '764', resourceId: resource.id, path: 'report.txt' });

      expect(response.status).toBe(403);
      expect(response.body.error_code).toBe('NEXTCLOUD_FILES_ACCESS_DENIED');
      expect(context.isProjectMember).not.toHaveBeenCalled();
      expect(context.findResource).not.toHaveBeenCalled();
      expect(context.decryptSecret).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    },
  );

  it('denies a non-member before the resource query or provider call', async () => {
    const resource = await createResource('tenant-a');
    const context = setup({ tenantId: 'tenant-a', role: 'reader', member: false });

    const response = await request(context.app)
      .get('/file')
      .query({ projectId: '764', resourceId: resource.id, path: 'report.txt' });

    expect(response.status).toBe(403);
    expect(response.body.error_code).toBe('NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED');
    expect(context.findResource).not.toHaveBeenCalled();
    expect(context.fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [{ role: 'reader' }, '764', 403, 'TENANT_CONTEXT_REQUIRED'],
    [{ tenantId: 'tenant-a' }, '764', 401, 'AUTHENTICATED_ACTOR_REQUIRED'],
    [{ tenantId: 'tenant-a', role: 'denied' }, '764', 403, 'NEXTCLOUD_FILES_ACCESS_DENIED'],
    [{ tenantId: 'tenant-a', role: 'reader' }, 'invalid', 400, 'NEXTCLOUD_FILES_PROJECT_REQUIRED'],
  ])(
    'rejects invalid tenant, role or Project before contacting the provider',
    async (options, projectId, status, code) => {
      const context = setup(options);
      const response = await request(context.app)
        .get('/file')
        .query({ projectId, resourceId: 'unused', path: 'report.txt' });

      expect(response.status).toBe(status);
      expect(response.body.error_code).toBe(code);
      expect(context.isProjectMember).not.toHaveBeenCalled();
      expect(context.findResource).not.toHaveBeenCalled();
      expect(context.fetcher).not.toHaveBeenCalled();
    },
  );
});
