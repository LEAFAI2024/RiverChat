jest.mock('~/config/tenantContext', () => ({
  getTenantId: jest.fn(),
  getUserId: jest.fn(),
}));

jest.mock('~/models/browserPasswordVault', () => ({
  createBrowserPasswordCredentialModel: () => mockCredentialModel,
}));

import type { Types } from 'mongoose';
import { getTenantId, getUserId } from '~/config/tenantContext';
import { createBrowserPasswordVaultMethods } from './browserPasswordVault';
import browserPasswordCredentialSchema from '~/schema/browserPasswordVault';

const USER_ID = '111111111111111111111111';
const OTHER_USER_ID = '222222222222222222222222';
const TENANT_ID = 'tenant-test';

const mockQuery = {
  select: jest.fn().mockReturnThis(),
  sort: jest.fn().mockReturnThis(),
  exec: jest.fn(),
};
const mockCredentialModel = {
  find: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
  exists: jest.fn(),
  deleteOne: jest.fn(),
};

function makeMongoose() {
  return {
    isObjectIdOrHexString: (value: string) => /^[a-f\d]{24}$/i.test(value),
    Types: {
      ObjectId: class TestObjectId {
        readonly value: string;
        constructor(value: string) {
          this.value = value;
        }
      },
    },
  } as unknown as typeof import('mongoose');
}

const row = {
  credentialId: 'credential-test',
  tenantId: TENANT_ID,
  userId: USER_ID as unknown as Types.ObjectId,
  origin: 'https://lib.example.com',
  hostname: 'lib.example.com',
  username: 'reader',
  encryptedPassword: 'must-not-leak',
  updatedAt: new Date('2026-11-24T00:00:00.000Z'),
};

describe('Browser password vault data methods', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getTenantId).mockReturnValue(TENANT_ID);
    jest.mocked(getUserId).mockReturnValue(USER_ID);
    mockQuery.select.mockReturnThis();
    mockQuery.sort.mockReturnThis();
    mockCredentialModel.find.mockReturnValue(mockQuery);
    mockCredentialModel.findOneAndUpdate.mockReturnValue(mockQuery);
    mockCredentialModel.deleteOne.mockReturnValue(mockQuery);
  });

  it('projects metadata only and scopes list queries by tenant and authenticated user', async () => {
    mockQuery.exec.mockResolvedValue([row]);
    const methods = createBrowserPasswordVaultMethods(makeMongoose());

    const result = await methods.listBrowserPasswordCredentials({
      tenantId: TENANT_ID,
      userId: USER_ID,
    });

    const query = mockCredentialModel.find.mock.calls[0]?.[0] as {
      tenantId: string;
      userId: { value: string };
    };
    expect(query.tenantId).toBe(TENANT_ID);
    expect(query.userId.value).toBe(USER_ID);
    expect(mockQuery.select).toHaveBeenCalledWith('credentialId origin hostname username updatedAt');
    expect(result[0]).toEqual({
      id: row.credentialId,
      origin: row.origin,
      hostname: row.hostname,
      username: row.username,
      passwordPresent: true,
      updatedAt: row.updatedAt.toISOString(),
    });
    expect(result[0]).not.toHaveProperty('encryptedPassword');
  });

  it('rejects tenant or user context mismatches before touching stored credentials', async () => {
    const methods = createBrowserPasswordVaultMethods(makeMongoose());
    jest.mocked(getTenantId).mockReturnValue('other-tenant');

    await expect(
      methods.listBrowserPasswordCredentials({ tenantId: TENANT_ID, userId: USER_ID }),
    ).rejects.toThrow('BROWSER_PASSWORD_SCOPE_MISMATCH');
    expect(mockCredentialModel.find).not.toHaveBeenCalled();

    jest.mocked(getTenantId).mockReturnValue(TENANT_ID);
    jest.mocked(getUserId).mockReturnValue(OTHER_USER_ID);
    await expect(
      methods.listBrowserPasswordCredentials({ tenantId: TENANT_ID, userId: USER_ID }),
    ).rejects.toThrow('BROWSER_PASSWORD_SCOPE_MISMATCH');
    expect(mockCredentialModel.find).not.toHaveBeenCalled();
  });

  it('creates a record with owner scope and encrypted password, returning metadata only', async () => {
    mockCredentialModel.create.mockResolvedValue(row);
    const methods = createBrowserPasswordVaultMethods(makeMongoose());

    const result = await methods.createBrowserPasswordCredential({
      tenantId: TENANT_ID,
      userId: USER_ID,
      id: row.credentialId,
      origin: row.origin,
      hostname: row.hostname,
      username: row.username,
      encryptedPassword: row.encryptedPassword,
    });

    expect(mockCredentialModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        userId: expect.objectContaining({ value: USER_ID }),
        credentialId: row.credentialId,
        encryptedPassword: row.encryptedPassword,
      }),
    );
    expect(result).not.toHaveProperty('encryptedPassword');
  });

  it('updates the origin and ciphertext together when a new password is supplied', async () => {
    mockQuery.exec.mockResolvedValue(row);
    const methods = createBrowserPasswordVaultMethods(makeMongoose());

    await methods.updateBrowserPasswordCredential({
      tenantId: TENANT_ID,
      userId: USER_ID,
      id: row.credentialId,
      origin: 'https://another.example.com',
      hostname: 'another.example.com',
      username: 'reader',
      encryptedPassword: 'v1:nonce:tag:ciphertext',
    });

    expect(mockCredentialModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: row.credentialId,
        tenantId: TENANT_ID,
        userId: expect.objectContaining({ value: USER_ID }),
      }),
      {
        $set: {
          origin: 'https://another.example.com',
          hostname: 'another.example.com',
          username: 'reader',
          encryptedPassword: 'v1:nonce:tag:ciphertext',
        },
      },
      { new: true, runValidators: true },
    );
  });

  it('deletes only inside the authenticated tenant and user scope', async () => {
    mockQuery.exec.mockResolvedValue({ deletedCount: 1 });
    const methods = createBrowserPasswordVaultMethods(makeMongoose());

    await expect(
      methods.deleteBrowserPasswordCredential({
        tenantId: TENANT_ID,
        userId: USER_ID,
        id: row.credentialId,
      }),
    ).resolves.toBe(true);

    expect(mockCredentialModel.deleteOne).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        userId: expect.objectContaining({ value: USER_ID }),
        credentialId: row.credentialId,
      }),
    );
  });

  it('retains the saved password only for an unchanged origin', async () => {
    mockQuery.exec.mockResolvedValue(row);
    const methods = createBrowserPasswordVaultMethods(makeMongoose());

    const result = await methods.updateBrowserPasswordCredential({
      tenantId: TENANT_ID,
      userId: USER_ID,
      id: row.credentialId,
      origin: row.origin,
      hostname: row.hostname,
      username: 'reader-updated',
    });

    expect(mockCredentialModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: row.credentialId,
        tenantId: TENANT_ID,
        origin: row.origin,
      }),
      { $set: { hostname: row.hostname, username: 'reader-updated' } },
      { new: true, runValidators: true },
    );
    expect(result.status).toBe('updated');
  });

  it('checks the schema keeps the ciphertext excluded from default projections and enforces one site per owner', () => {
    expect(browserPasswordCredentialSchema.path('encryptedPassword')?.options.select).toBe(false);
    expect(
      browserPasswordCredentialSchema.indexes().some(
        ([index, options]) =>
          JSON.stringify(index) === JSON.stringify({ tenantId: 1, userId: 1, origin: 1 }) &&
          options.unique === true,
      ),
    ).toBe(true);
  });
});
