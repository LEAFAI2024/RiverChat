import { Types } from 'mongoose';
import type { NextcloudFileResourceRecord } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { AdminNextcloudFilesDeps } from './nextcloudFiles';
import type { ServerRequest } from '~/types/http';
import { createAdminNextcloudFilesHandlers } from './nextcloudFiles';

function setup(overrides: Partial<AdminNextcloudFilesDeps> = {}) {
  const id = new Types.ObjectId();
  const resource: NextcloudFileResourceRecord = {
    id: new Types.ObjectId().toString(),
    tenantId: 'tenant-a',
    projectId: '764',
    serverUrl: 'https://files.example.com',
    displayName: 'Community documents',
    username: 'files-service',
    rootPath: '/Shared',
    credentialPresent: true,
    active: true,
    revision: 1,
    createdBy: id.toString(),
    updatedBy: id.toString(),
  };
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = {
    user: { _id: id, tenantId: 'tenant-a' },
    params: {},
    query: {},
    body: {},
  } as unknown as ServerRequest;
  const res = { status, json } as unknown as Response;
  const deps: AdminNextcloudFilesDeps = {
    withTenantContext: jest.fn((_tenantId, next) => next()),
    createAuditedNextcloudFileResource: jest.fn().mockResolvedValue(resource),
    listNextcloudFileResources: jest.fn().mockResolvedValue([resource]),
    findNextcloudFileResourceById: jest.fn().mockResolvedValue(resource),
    updateAuditedNextcloudFileResource: jest.fn().mockResolvedValue(resource),
    listLeafProjects: jest.fn().mockResolvedValue([{ groupId: '764', name: 'Hillcrest' }]),
    ...overrides,
  };
  return {
    id,
    resource,
    req,
    res,
    json,
    status,
    deps,
    handlers: createAdminNextcloudFilesHandlers(deps, { CREDS_KEY: 'a'.repeat(64) }),
  };
}

describe('admin Nextcloud Files resource handlers', () => {
  it.each(['create', 'update'] as const)(
    'reports a confirmed aborted %s as a failure',
    async (operation) => {
      const aborted = Object.assign(new Error('aborted'), {
        code: 'NEXTCLOUD_FILES_TRANSACTION_ABORTED',
      });
      const context = setup({
        createAuditedNextcloudFileResource: jest.fn().mockRejectedValue(aborted),
        updateAuditedNextcloudFileResource: jest.fn().mockRejectedValue(aborted),
      });
      context.req.params = { id: context.resource.id };
      context.req.body =
        operation === 'create'
          ? {
              projectId: '764',
              serverUrl: 'https://files.example.com',
              displayName: 'Files',
              username: 'service',
              rootPath: '/Shared',
              appPassword: 'secret',
              reason: 'Register',
            }
          : { expectedRevision: 1, active: false, reason: 'Update' };
      await context.handlers[operation](context.req, context.res);
      expect(context.status).toHaveBeenCalledWith(503);
      expect(context.json).toHaveBeenCalledWith({
        success: false,
        error_code:
          operation === 'create'
            ? 'NEXTCLOUD_FILES_RESOURCE_CREATE_FAILED'
            : 'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED',
      });
    },
  );
  it('reports a rolled-back duplicate Project as a conflict', async () => {
    const context = setup({
      createAuditedNextcloudFileResource: jest.fn().mockRejectedValue(
        Object.assign(new Error('Project already assigned'), {
          code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
        }),
      ),
    });
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Files',
      username: 'service',
      rootPath: '/Shared',
      appPassword: 'secret',
      reason: 'Register',
    } as typeof context.req.body;
    await context.handlers.create(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
    });
  });
  it('reports an uncertain transaction result without claiming a commit', async () => {
    const context = setup({
      createAuditedNextcloudFileResource: jest
        .fn()
        .mockRejectedValue(new Error('transaction failed')),
    });
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Files',
      username: 'service',
      rootPath: '/Shared',
      appPassword: 'secret',
      reason: 'Register',
    } as typeof context.req.body;
    await context.handlers.create(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_SAVE_UNCERTAIN',
    });
  });
  it('does not prevent startup without a key and fails closed when registering a credential', async () => {
    const context = setup();
    const handlers = createAdminNextcloudFilesHandlers(context.deps, { CREDS_KEY: '' });
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Documents',
      username: 'service',
      rootPath: '/Shared',
      appPassword: 'secret',
      reason: 'Register',
    } as typeof context.req.body;
    await handlers.create(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_RESOURCE_CREATE_FAILED',
    });
    expect(context.deps.createAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });
  it('reports an update read failure before any write', async () => {
    const context = setup({
      findNextcloudFileResourceById: jest.fn().mockRejectedValue(new Error('offline')),
    });
    context.req.params = { id: context.resource.id };
    context.req.body = {
      expectedRevision: 1,
      active: false,
      reason: 'Disable',
    } as typeof context.req.body;
    await context.handlers.update(context.req, context.res);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED',
    });
    expect(context.deps.updateAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });
  it('reports an uncertain update transaction result without claiming a commit', async () => {
    const context = setup({
      updateAuditedNextcloudFileResource: jest.fn().mockRejectedValue(new Error('offline')),
    });
    context.req.params = { id: context.resource.id };
    context.req.body = {
      expectedRevision: 1,
      active: false,
      reason: 'Disable',
    } as typeof context.req.body;
    await context.handlers.update(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(503);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_SAVE_UNCERTAIN',
    });
    expect(context.deps.updateAuditedNextcloudFileResource).toHaveBeenCalledTimes(1);
  });
  it('reports a rolled-back duplicate Project on update as a conflict', async () => {
    const context = setup({
      updateAuditedNextcloudFileResource: jest.fn().mockRejectedValue(
        Object.assign(new Error('Project already assigned'), {
          code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
        }),
      ),
    });
    context.req.params = { id: context.resource.id };
    context.req.body = {
      expectedRevision: 1,
      active: false,
      reason: 'Update',
    } as typeof context.req.body;
    await context.handlers.update(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
    });
  });
  it('allows deactivation of an existing Project resource even if the directory no longer lists it', async () => {
    const context = setup({ listLeafProjects: jest.fn().mockResolvedValue([]) });
    context.req.params = { id: context.resource.id };
    context.req.body = {
      projectId: '764',
      active: false,
      expectedRevision: 1,
      reason: 'Deactivate',
    } as typeof context.req.body;
    await context.handlers.update(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(200);
    expect(context.deps.updateAuditedNextcloudFileResource).toHaveBeenCalledWith(
      expect.objectContaining({ fields: expect.objectContaining({ active: false }) }),
      expect.anything(),
    );
    expect(context.deps.listLeafProjects).not.toHaveBeenCalled();
  });

  it('rejects changing the resource to an unregistered Project', async () => {
    const context = setup({ listLeafProjects: jest.fn().mockResolvedValue([]) });
    context.req.params = { id: context.resource.id };
    context.req.body = {
      projectId: '765',
      expectedRevision: 1,
      reason: 'Move Project',
    } as typeof context.req.body;
    await context.handlers.update(context.req, context.res);
    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.updateAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });
  it('requires a new credential before changing the server URL', async () => {
    const context = setup();
    context.req.params = { id: context.resource.id };
    context.req.body = {
      serverUrl: 'https://other.example.com',
      expectedRevision: 1,
      reason: 'Move documents',
    } as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.json).toHaveBeenCalledWith({
      success: false,
      error_code: 'NEXTCLOUD_FILES_SERVER_PASSWORD_REQUIRED',
    });
    expect(context.deps.updateAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });

  it('encrypts a replacement credential when changing the server URL', async () => {
    const context = setup();
    context.req.params = { id: context.resource.id };
    context.req.body = {
      serverUrl: 'https://other.example.com',
      appPassword: 'replacement-secret',
      expectedRevision: 1,
      reason: 'Move documents',
    } as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    const saved = (context.deps.updateAuditedNextcloudFileResource as jest.Mock).mock.calls[0][0];
    expect(saved.fields.serverUrl).toBe('https://other.example.com');
    expect(saved.fields.encryptedAppPassword).toBeDefined();
    expect(saved.fields.encryptedAppPassword).not.toContain('replacement-secret');
  });

  it('allows an unchanged server URL without replacing the credential', async () => {
    const context = setup();
    context.req.params = { id: context.resource.id };
    context.req.body = {
      serverUrl: context.resource.serverUrl,
      expectedRevision: 1,
      reason: 'Update resource',
    } as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(200);
    const saved = (context.deps.updateAuditedNextcloudFileResource as jest.Mock).mock.calls[0][0];
    expect(saved.fields.encryptedAppPassword).toBeUndefined();
  });

  it.each(['', 'x'.repeat(4097)])('rejects an invalid replacement credential', async (password) => {
    const context = setup();
    context.req.params = { id: context.resource.id };
    context.req.body = {
      serverUrl: 'https://other.example.com',
      appPassword: password,
      expectedRevision: 1,
      reason: 'Move documents',
    } as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.updateAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });

  it('rejects a stale revision before changing the destination or credential', async () => {
    const context = setup();
    context.req.params = { id: context.resource.id };
    context.req.body = {
      serverUrl: 'https://other.example.com',
      appPassword: 'replacement-secret',
      expectedRevision: 2,
      reason: 'Move documents',
    } as typeof context.req.body;

    await context.handlers.update(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(409);
    expect(context.deps.updateAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });

  it('encrypts credentials and never returns the plaintext or ciphertext', async () => {
    const context = setup();
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Community documents',
      username: 'files-service',
      appPassword: 'sensitive-password',
      rootPath: '/Shared',
      reason: 'Initial resource registration',
    } as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    const saved = (context.deps.createAuditedNextcloudFileResource as jest.Mock).mock.calls[0][0];
    expect(saved.encryptedAppPassword).not.toBe('sensitive-password');
    expect(JSON.stringify(context.json.mock.calls[0][0])).not.toContain('sensitive-password');
    expect(JSON.stringify(context.json.mock.calls[0][0])).not.toContain(saved.encryptedAppPassword);
  });

  it('rejects unsafe roots and unregistered Projects before persistence', async () => {
    const context = setup();
    context.req.body = {
      projectId: '764',
      displayName: 'Community documents',
      username: 'files-service',
      appPassword: 'sensitive-password',
      rootPath: '//other-host/path',
      reason: 'Test invalid root',
    } as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.createAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });

  it('rejects double-encoded traversal roots before persistence', async () => {
    const context = setup();
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Community documents',
      username: 'files-service',
      appPassword: 'sensitive-password',
      rootPath: '/Shared/%252e%252e/private',
      reason: 'Reject encoded traversal',
    } as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.createAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });

  it('rejects usernames that can corrupt HTTP Basic authentication', async () => {
    const context = setup();
    context.req.body = {
      projectId: '764',
      serverUrl: 'https://files.example.com',
      displayName: 'Community documents',
      username: 'user:password',
      appPassword: 'sensitive-password',
      rootPath: '/Shared',
      reason: 'Reject invalid username',
    } as typeof context.req.body;

    await context.handlers.create(context.req, context.res);

    expect(context.status).toHaveBeenCalledWith(400);
    expect(context.deps.createAuditedNextcloudFileResource).not.toHaveBeenCalled();
  });
});
