import type { BrowserPasswordCredentialScope } from '~/types/browserPasswordVault';
import type {
  BrowserPasswordCredentialSummary,
  CreateBrowserPasswordCredentialRecord,
  UpdateBrowserPasswordCredentialRecord,
} from '~/types/browserPasswordVault';
import { getTenantId, getUserId } from '~/config/tenantContext';
import { createBrowserPasswordCredentialModel } from '~/models/browserPasswordVault';

export type BrowserPasswordVaultMethods = {
  listBrowserPasswordCredentials: (
    scope: BrowserPasswordCredentialScope,
  ) => Promise<BrowserPasswordCredentialSummary[]>;
  createBrowserPasswordCredential: (
    input: CreateBrowserPasswordCredentialRecord,
  ) => Promise<BrowserPasswordCredentialSummary>;
  updateBrowserPasswordCredential: (
    input: UpdateBrowserPasswordCredentialRecord,
  ) => Promise<
    | { status: 'updated'; entry: BrowserPasswordCredentialSummary }
    | { status: 'not_found' }
    | { status: 'password_required' }
  >;
  deleteBrowserPasswordCredential: (
    scope: BrowserPasswordCredentialScope & { id: string },
  ) => Promise<boolean>;
};

function assertScope(mongoose: typeof import('mongoose'), scope: BrowserPasswordCredentialScope) {
  if (
    !scope.tenantId ||
    getTenantId() !== scope.tenantId ||
    !scope.userId ||
    getUserId() !== scope.userId
  ) {
    throw new Error('BROWSER_PASSWORD_SCOPE_MISMATCH');
  }
  if (!mongoose.isObjectIdOrHexString(scope.userId)) {
    throw new TypeError('BROWSER_PASSWORD_USER_ID_INVALID');
  }
  return new mongoose.Types.ObjectId(scope.userId);
}

function toSummary(row: {
  credentialId: string;
  origin: string;
  hostname: string;
  username: string;
  updatedAt?: Date;
}): BrowserPasswordCredentialSummary {
  return {
    id: row.credentialId,
    origin: row.origin,
    hostname: row.hostname,
    username: row.username,
    passwordPresent: true,
    updatedAt: row.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

export function createBrowserPasswordVaultMethods(
  mongoose: typeof import('mongoose'),
): BrowserPasswordVaultMethods {
  const Credential = createBrowserPasswordCredentialModel(mongoose);

  async function listBrowserPasswordCredentials(scope: BrowserPasswordCredentialScope) {
    const userId = assertScope(mongoose, scope);
    const rows = await Credential.find({ tenantId: scope.tenantId, userId })
      .select('credentialId origin hostname username updatedAt')
      .sort({ updatedAt: -1, credentialId: 1 })
      .exec();
    return rows.map(toSummary);
  }

  async function createBrowserPasswordCredential(input: CreateBrowserPasswordCredentialRecord) {
    const userId = assertScope(mongoose, input);
    const row = await Credential.create({
      credentialId: input.id,
      tenantId: input.tenantId,
      userId,
      origin: input.origin,
      hostname: input.hostname,
      username: input.username,
      encryptedPassword: input.encryptedPassword,
    });
    return toSummary(row);
  }

  async function updateBrowserPasswordCredential(input: UpdateBrowserPasswordCredentialRecord) {
    const userId = assertScope(mongoose, input);
    const owner = { credentialId: input.id, tenantId: input.tenantId, userId };
    const sameOrigin = input.encryptedPassword === undefined;
    const fields = sameOrigin
      ? { hostname: input.hostname, username: input.username }
      : {
          origin: input.origin,
          hostname: input.hostname,
          username: input.username,
          encryptedPassword: input.encryptedPassword,
        };
    const row = await Credential.findOneAndUpdate(
      { ...owner, ...(sameOrigin ? { origin: input.origin } : {}) },
      { $set: fields },
      { new: true, runValidators: true },
    )
      .select('credentialId origin hostname username updatedAt')
      .exec();
    if (row) {
      return { status: 'updated' as const, entry: toSummary(row) };
    }
    if (await Credential.exists(owner)) {
      return { status: 'password_required' as const };
    }
    return { status: 'not_found' as const };
  }

  async function deleteBrowserPasswordCredential(
    scope: BrowserPasswordCredentialScope & { id: string },
  ) {
    const userId = assertScope(mongoose, scope);
    const result = await Credential.deleteOne({
      credentialId: scope.id,
      tenantId: scope.tenantId,
      userId,
    }).exec();
    return result.deletedCount === 1;
  }

  return {
    listBrowserPasswordCredentials,
    createBrowserPasswordCredential,
    updateBrowserPasswordCredential,
    deleteBrowserPasswordCredential,
  };
}
