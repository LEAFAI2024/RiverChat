import express from 'express';
import request from 'supertest';
import type { TenantLeafDirectoryAccount } from '@librechat/data-schemas';
import type { ProjectIdentityCandidate } from '../foundation/service';
import type { NativeLeafUser } from '../login/provision';
import type { AuthContext } from '../foundation/types';
import { createProjectInviteeRouter } from './invitees';
import { FoundationError } from '../foundation/types';

const owner: AuthContext = {
  tenantId: 'tenant-a',
  riverUserId: 'ffffffffffffffffffffffff',
  leafUserId: 'leaf-owner',
  sessionId: 'session-a',
};

function id(value: number): string {
  return value.toString(16).padStart(24, '0');
}

function identity(
  riverUserId: string,
  leafUserId: string,
  displayName: string,
  ambiguousSource = false,
  email?: string,
): ProjectIdentityCandidate {
  return { riverUserId, leafUserId, displayName, email, ambiguousSource };
}

function account(
  riverUserId: string,
  leafUserId: string,
  displayName: string,
  email: string,
  tenantId = owner.tenantId,
  ambiguousSource = false,
): TenantLeafDirectoryAccount {
  return { riverUserId, leafUserId, displayName, email, tenantId, ambiguousSource };
}

function page<T extends { riverUserId: string }>(
  all: T[],
  afterRiverUserId: string | null,
  limit: number,
  coverage: 'complete' | 'partial' = 'complete',
  search = '',
) {
  const remaining = all
    .filter((item) => afterRiverUserId === null || item.riverUserId > afterRiverUserId)
    .filter((item) => {
      if (!search) return true;
      const record = item as T & { displayName?: string; email?: string };
      return (
        record.displayName?.toLowerCase().includes(search) === true ||
        record.email?.toLowerCase().includes(search) === true
      );
    });
  const items = remaining.slice(0, limit);
  const hasMore = remaining.length > limit;
  return {
    items,
    coverage,
    hasMore,
    nextRiverUserId: hasMore ? (items[items.length - 1]?.riverUserId ?? null) : null,
  };
}

function setup(
  input: {
    identities?: ProjectIdentityCandidate[];
    accounts?: TenantLeafDirectoryAccount[];
    context?: () => Promise<AuthContext>;
    authorizeActor?: (context: AuthContext, groupId: string) => Promise<void>;
    verifyCandidateAccess?: (value: {
      tenantId: string;
      riverUserId: string;
      leafUserId: string;
      groupId: string;
      requireIdentity: boolean;
    }) => Promise<boolean>;
    findNativeUser?: (riverUserId: string) => Promise<NativeLeafUser | null>;
    identityCoverage?: 'complete' | 'partial';
    accountCoverage?: 'complete' | 'partial';
  } = {},
) {
  const identities = input.identities ?? [];
  const accounts = input.accounts ?? [];
  const context = jest.fn(input.context ?? (async () => owner));
  const authorizeActor = jest.fn(input.authorizeActor ?? (async () => {}));
  const listIdentities = jest.fn(
    async (_tenantId: string, after: string | null, limit: number, search: string) =>
      page(identities, after, limit, input.identityCoverage, search),
  );
  const listAccounts = jest.fn(
    async (_tenantId: string, after: string | null, limit: number, search: string) =>
      page(accounts, after, limit, input.accountCoverage, search),
  );
  const findNativeUser = jest.fn(
    input.findNativeUser ??
      (async (riverUserId: string) => {
        const nativeAccount = accounts.find((item) => item.riverUserId === riverUserId);
        return nativeAccount
          ? {
              _id: { toString: () => nativeAccount.riverUserId },
              provider: 'leaf',
              idOnTheSource: nativeAccount.leafUserId,
              tenantId: nativeAccount.tenantId,
              name: nativeAccount.displayName,
              email: nativeAccount.email,
            }
          : null;
      }),
  );
  const verifyCandidateAccess = jest.fn(input.verifyCandidateAccess ?? (async () => true));
  const reportFailure = jest.fn();
  const app = express();
  app.use(
    '/contacts',
    createProjectInviteeRouter({
      requireAuth(_req, _res, next) {
        next();
      },
      context,
      authorizeActor,
      listIdentities,
      listAccounts,
      findNativeUser,
      verifyCandidateAccess,
      reportFailure,
    }),
  );
  return {
    app,
    context,
    authorizeActor,
    listIdentities,
    listAccounts,
    findNativeUser,
    verifyCandidateAccess,
    reportFailure,
  };
}

describe('Project invitee directory HTTP', () => {
  test('merges exact tenant accounts with Foundation identities, excludes actor, and verifies project access', async () => {
    const selected = account(id(1), 'leaf-1', 'Elaine Tan', 'elaine@example.test');
    const mismatched = account(id(2), 'leaf-wrong', 'Wrong mapping', 'wrong@example.test');
    const ownAccount = account(owner.riverUserId, owner.leafUserId, 'Owner', 'owner@example.test');
    const { app, verifyCandidateAccess, findNativeUser, reportFailure } = setup({
      identities: [
        identity(id(1), 'leaf-1', 'Foundation Elaine'),
        identity(id(2), 'leaf-2', 'Foundation Wrong'),
      ],
      accounts: [selected, mismatched, ownAccount],
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(503);

    expect(response.body).toEqual({
      success: false,
      error_code: 'CONTACTS_DIRECTORY_INCOMPLETE',
    });
    expect(response.body.items).toBeUndefined();
    expect(reportFailure).toHaveBeenCalledWith('CONTACTS_DIRECTORY_INCOMPLETE');
    expect(verifyCandidateAccess).toHaveBeenCalledTimes(1);
    expect(verifyCandidateAccess).toHaveBeenCalledWith({
      tenantId: owner.tenantId,
      riverUserId: id(1),
      leafUserId: 'leaf-1',
      groupId: '764',
      requireIdentity: true,
    });
    expect(findNativeUser).toHaveBeenCalledWith(id(1), {
      tenantId: owner.tenantId,
      leafUserId: 'leaf-1',
    });
  });

  test('resolves a tenantless legacy account only through its exact Foundation identity', async () => {
    const candidateId = id(7);
    const legacy = {
      _id: { toString: () => candidateId },
      provider: 'leaf',
      idOnTheSource: 'leaf-legacy',
      name: 'Legacy colleague',
      email: 'legacy@example.test',
    } satisfies NativeLeafUser;
    const { app, findNativeUser, verifyCandidateAccess } = setup({
      identities: [identity(candidateId, 'leaf-legacy', 'Foundation name')],
      findNativeUser: async (riverUserId) => (riverUserId === candidateId ? legacy : null),
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(200);

    expect(response.body).toMatchObject({
      coverage: 'complete',
      items: [{ userId: candidateId, displayName: 'Legacy colleague', email: 'legacy@example.test' }],
      hasMore: false,
      nextCursor: null,
    });
    expect(verifyCandidateAccess).toHaveBeenCalledWith({
      tenantId: owner.tenantId,
      riverUserId: candidateId,
      leafUserId: 'leaf-legacy',
      groupId: '764',
      requireIdentity: true,
    });
    expect(findNativeUser).toHaveBeenNthCalledWith(1, candidateId, {
      tenantId: owner.tenantId,
      leafUserId: 'leaf-legacy',
    });
    expect(findNativeUser).toHaveBeenNthCalledWith(2, candidateId, {
      tenantId: owner.tenantId,
      leafUserId: 'leaf-legacy',
    });
  });

  test('uses a verified email as the display label when a registered account has no name', async () => {
    const candidateId = id(8);
    const { app } = setup({
      identities: [identity(candidateId, 'leaf-8', '', false, 'colleague@example.test')],
      accounts: [account(candidateId, 'leaf-8', '', '')],
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(200);

    expect(response.body).toMatchObject({
      coverage: 'complete',
      items: [
        {
          userId: candidateId,
          displayName: 'colleague@example.test',
          email: 'colleague@example.test',
        },
      ],
      hasMore: false,
    });
  });

  test('keeps an account without a name or email out of the invite list and marks coverage partial', async () => {
    const candidateId = id(9);
    const { app, verifyCandidateAccess } = setup({
      identities: [identity(candidateId, 'leaf-9', '')],
      accounts: [account(candidateId, 'leaf-9', '', '')],
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(503);

    expect(response.body).toEqual({
      success: false,
      error_code: 'CONTACTS_DIRECTORY_INCOMPLETE',
    });
    expect(response.body.items).toBeUndefined();
    expect(verifyCandidateAccess).not.toHaveBeenCalled();
  });

  test('searches server-side over both display name and registered account email', async () => {
    const filler = Array.from({ length: 24 }, (_, index) =>
      account(
        id(index + 1),
        `leaf-${index + 1}`,
        `Other ${index + 1}`,
        `other${index + 1}@example.test`,
      ),
    );
    const { app, verifyCandidateAccess, listAccounts } = setup({
      accounts: [
        ...filler,
        account(id(25), 'leaf-25', 'Alex Tan', 'alex@example.test'),
        account(id(26), 'leaf-26', 'Elaine Wong', 'elaine@other.test'),
      ],
    });

    const byName = await request(app).get('/contacts/groups/764/invitees?search=alex').expect(200);
    const byEmail = await request(app)
      .get('/contacts/groups/764/invitees?search=ELAINE%40OTHER.TEST')
      .expect(200);

    expect(byEmail.body.items).toEqual([
      { userId: id(26), displayName: 'Elaine Wong', email: 'elaine@other.test' },
    ]);
    expect(byName.body.items).toEqual([
      { userId: id(25), displayName: 'Alex Tan', email: 'alex@example.test' },
    ]);
    expect(listAccounts).toHaveBeenNthCalledWith(1, owner.tenantId, null, 21, 'alex');
    expect(listAccounts).toHaveBeenNthCalledWith(2, owner.tenantId, null, 21, 'elaine@other.test');
    expect(verifyCandidateAccess).toHaveBeenCalledTimes(2);
  });

  test('uses stable keyset cursors and keeps complete coverage separate from pagination', async () => {
    const accounts = Array.from({ length: 25 }, (_, index) =>
      account(
        id(index + 1),
        `leaf-${index + 1}`,
        `User ${index + 1}`,
        `user${index + 1}@example.test`,
      ),
    );
    const { app, listAccounts } = setup({ accounts });

    const first = await request(app).get('/contacts/groups/764/invitees').expect(200);
    expect(first.body.items).toHaveLength(20);
    expect(first.body.coverage).toBe('complete');
    expect(first.body.hasMore).toBe(true);
    expect(first.body.nextCursor).toEqual(expect.any(String));

    const second = await request(app)
      .get(`/contacts/groups/764/invitees?cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .expect(200);
    expect(listAccounts).toHaveBeenLastCalledWith(owner.tenantId, id(20), 21, '');
    expect(second.body.items.map((item: { userId: string }) => item.userId)).toEqual(
      accounts.slice(20).map((item) => item.riverUserId),
    );
    expect(second.body.hasMore).toBe(false);
    expect(second.body.nextCursor).toBeNull();
  });

  test('includes the current account only when explicitly requested for a contact directory', async () => {
    const ownAccount = account(owner.riverUserId, owner.leafUserId, 'Current User', 'owner@example.test');
    const colleague = account(id(1), 'leaf-1', 'Colleague', 'colleague@example.test');
    const { app } = setup({ accounts: [ownAccount, colleague] });

    const invitees = await request(app).get('/contacts/groups/764/invitees').expect(200);
    const contacts = await request(app)
      .get('/contacts/groups/764/invitees?includeSelf=true')
      .expect(200);

    expect(invitees.body.items.map((item: { userId: string }) => item.userId)).toEqual([id(1)]);
    expect(contacts.body.items.map((item: { userId: string }) => item.userId)).toEqual([
      id(1),
      owner.riverUserId,
    ]);
  });

  test('binds cursors to actor, project and search', async () => {
    const accounts = Array.from({ length: 25 }, (_, index) =>
      account(id(index + 1), `leaf-${index + 1}`, `Alex ${index + 1}`, `alex${index + 1}@test`),
    );
    const { app, listAccounts } = setup({ accounts });
    const first = await request(app).get('/contacts/groups/764/invitees?search=alex').expect(200);

    await request(app)
      .get(
        `/contacts/groups/764/invitees?search=other&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      )
      .expect(400);
    await request(app)
      .get(`/contacts/groups/764/invitees?includeSelf=true&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .expect(400);
    expect(listAccounts).toHaveBeenCalledTimes(1);
  });

  test('fails closed when current AccessRight verification fails instead of returning an empty page', async () => {
    const { app, reportFailure } = setup({
      accounts: [account(id(1), 'leaf-1', 'Elaine', 'elaine@example.test')],
      verifyCandidateAccess: async () => {
        throw new Error('AccessRight unavailable');
      },
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(503);
    expect(response.body).toEqual({ success: false, error_code: 'CONTACTS_DIRECTORY_FAILED' });
    expect(response.body.items).toBeUndefined();
    expect(reportFailure).toHaveBeenCalledWith('CONTACTS_DIRECTORY_FAILED');
  });

  test('returns a valid empty page when the candidate has no current project access', async () => {
    const { app } = setup({
      accounts: [account(id(1), 'leaf-1', 'Elaine', 'elaine@example.test')],
      verifyCandidateAccess: async () => false,
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(200);

    expect(response.body).toMatchObject({
      coverage: 'complete',
      items: [],
      hasMore: false,
      nextCursor: null,
    });
  });

  test('revalidates actor session and project access after candidate resolution', async () => {
    const changedOwner = { ...owner, sessionId: 'replaced-session' };
    const context = jest
      .fn<Promise<AuthContext>, []>()
      .mockResolvedValueOnce(owner)
      .mockResolvedValueOnce(owner)
      .mockResolvedValueOnce(changedOwner);
    const { app, verifyCandidateAccess } = setup({
      accounts: [account(id(1), 'leaf-1', 'Elaine', 'elaine@example.test')],
      context,
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(401);
    expect(response.body.items).toBeUndefined();
    expect(verifyCandidateAccess).toHaveBeenCalledTimes(1);
  });

  test('rejects an unauthorized project before listing candidates', async () => {
    const { app, listIdentities, listAccounts } = setup({
      authorizeActor: async () => {
        throw new FoundationError('PERMISSION_DENIED');
      },
    });

    await request(app).get('/contacts/groups/765/invitees').expect(403);
    expect(listIdentities).not.toHaveBeenCalled();
    expect(listAccounts).not.toHaveBeenCalled();
  });

  test('marks source collision pages partial and omits ambiguous identities', async () => {
    const { app, verifyCandidateAccess } = setup({
      accounts: [
        account(id(1), 'leaf-1', 'Duplicate', 'duplicate@example.test', owner.tenantId, true),
      ],
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(503);
    expect(response.body).toEqual({
      success: false,
      error_code: 'CONTACTS_DIRECTORY_INCOMPLETE',
    });
    expect(response.body.items).toBeUndefined();
    expect(verifyCandidateAccess).not.toHaveBeenCalled();
  });

  test('omits a verified LEAF identity with no registered RiverChat account', async () => {
    const { app, findNativeUser } = setup({
      identities: [identity(id(1), 'leaf-1', 'No account')],
      findNativeUser: async () => null,
    });

    const response = await request(app).get('/contacts/groups/764/invitees').expect(200);
    expect(response.body).toMatchObject({
      coverage: 'complete',
      items: [],
      hasMore: false,
      nextCursor: null,
    });
    expect(findNativeUser).toHaveBeenCalledWith(id(1), {
      tenantId: owner.tenantId,
      leafUserId: 'leaf-1',
    });
  });

  test.each(['identityCoverage', 'accountCoverage'] as const)(
    'fails closed when the %s source reports partial coverage',
    async (source) => {
      const candidateId = id(2);
      const sourceCoverage = source === 'identityCoverage'
        ? { identityCoverage: 'partial' as const }
        : { accountCoverage: 'partial' as const };
      const { app, reportFailure } = setup({
        identities: [identity(candidateId, 'leaf-2', 'Registered account')],
        accounts: [account(candidateId, 'leaf-2', 'Registered account', 'member@example.test')],
        ...sourceCoverage,
      });

      const response = await request(app).get('/contacts/groups/764/invitees').expect(503);
      expect(response.body).toEqual({
        success: false,
        error_code: 'CONTACTS_DIRECTORY_INCOMPLETE',
      });
      expect(response.body.items).toBeUndefined();
      expect(reportFailure).toHaveBeenCalledWith('CONTACTS_DIRECTORY_INCOMPLETE');
    },
  );
});
