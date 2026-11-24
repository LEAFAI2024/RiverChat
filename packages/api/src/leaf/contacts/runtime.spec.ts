import type { Pool, PoolClient } from 'pg';
import type { Request } from 'express';
import type { LeafFoundation } from '../foundation/service';
import type { LeafRuntimeOptions } from '../login/runtime';
import type { LeafLoginBridge } from '../login/bridge';
import { LeafCommunityReadClient } from '../work/community-tools';
import { createResidentLookupRouter } from './resident-http';
import { createCommunityContactsRouter } from './directory';
import { createCommunityContactsRuntime } from './runtime';
import { createProjectInviteeRouter } from './invitees';
import { LEAF_SESSION_COOKIE } from '../login/http';
jest.mock('./directory', () => ({ createCommunityContactsRouter: jest.fn(() => jest.fn()) }));
jest.mock('./invitees', () => ({ createProjectInviteeRouter: jest.fn(() => jest.fn()) }));
jest.mock('./resident-http', () => ({ createResidentLookupRouter: jest.fn(() => jest.fn()) }));
const owner = {
  tenantId: 'test-tenant',
  riverUserId: 'test-owner',
  leafUserId: '1',
  sessionId: 'test-session',
};
function setup(endpoint?: string) {
  const context = jest.fn().mockResolvedValue(owner);
  const createScope = jest.fn().mockResolvedValue({});
  const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
  const listProjectIdentityCandidates = jest.fn().mockResolvedValue({
    items: [],
    coverage: 'complete',
    hasMore: false,
    nextRiverUserId: null,
  });
  const verifyDirectoryProjectAccess = jest.fn().mockResolvedValue(true);
  const native = {
    env: endpoint ? { LEAF_WORK_MCP_URL: endpoint } : {},
    isLeafUser: jest.fn().mockReturnValue(true),
    getNativeUserId: jest.fn().mockReturnValue(owner.riverUserId),
    requireAuth: jest.fn(),
    reportFailure: jest.fn(),
    findNativeUser: jest.fn().mockResolvedValue(null),
    listTenantLeafDirectoryAccounts: jest.fn().mockResolvedValue({
      items: [],
      coverage: 'complete',
      hasMore: false,
      nextRiverUserId: null,
    }),
  };
  createCommunityContactsRuntime({
    pool: {} as Pool,
    ready: Promise.resolve(),
    bridge: { context } as unknown as LeafLoginBridge,
    foundation: {
      createScope,
      verifyUserGroupAccess,
      listProjectIdentityCandidates,
      verifyDirectoryProjectAccess,
    } as unknown as LeafFoundation,
    native: native as unknown as LeafRuntimeOptions,
    publicOrigin: 'http://localhost:33090',
  });
  const calls = jest.mocked(createCommunityContactsRouter).mock.calls;
  const options = calls[calls.length - 1][0];
  const inviteeCalls = jest.mocked(createProjectInviteeRouter).mock.calls;
  const inviteeOptions = inviteeCalls[inviteeCalls.length - 1][0];
  const residentCalls = jest.mocked(createResidentLookupRouter).mock.calls;
  const residentOptions = residentCalls[residentCalls.length - 1][0];
  return {
    options,
    inviteeOptions,
    residentOptions,
    context,
    createScope,
    verifyUserGroupAccess,
    listProjectIdentityCandidates,
    verifyDirectoryProjectAccess,
    native,
  };
}
afterEach(() => jest.restoreAllMocks());
test('identity comes from native user and protected LEAF cookie, reusing supplied SQL client', async () => {
  const { options, context } = setup();
  const req = { cookies: { [LEAF_SESSION_COOKIE]: owner.sessionId } } as unknown as Request;
  const client = {} as PoolClient;
  expect(await options.context(req, client)).toEqual(owner);
  expect(context).toHaveBeenCalledWith(owner.riverUserId, owner.sessionId, client);
});
test('non-LEAF native user is rejected before bridge lookup', async () => {
  const { options, native, context } = setup();
  native.isLeafUser.mockReturnValue(false);
  await expect(options.context({} as Request)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(context).not.toHaveBeenCalled();
});
test('missing cookie does not invent a session', async () => {
  const { options, context } = setup();
  await expect(options.context({ cookies: {} } as Request)).rejects.toMatchObject({
    code: 'SESSION_INVALID',
  });
  expect(context).not.toHaveBeenCalled();
});
test('authorization uses existing PMS read scope on the caller transaction', async () => {
  const { options, createScope } = setup();
  const client = {} as PoolClient;
  await options.authorize({} as Request, owner, '764', client);
  expect(createScope).toHaveBeenCalledWith(
    owner,
    {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    },
    client,
  );
});
test('resident lookup uses existing Visitor read scope, not PMS role-user permission', async () => {
  const { residentOptions, createScope } = setup();
  await residentOptions.authorize(owner, '764');
  expect(createScope).toHaveBeenCalledWith(owner, {
    type: 'single',
    groupIds: ['764'],
    permission: { moduleCode: 'MODULE__VISITOR', capability: 'read' },
  });
});
test('absent endpoint is explicit rather than SQL or alternate project fallback', async () => {
  const { options } = setup();
  await expect(options.readSource('764')).rejects.toMatchObject({
    code: 'COMMUNITY_MCP_NOT_CONFIGURED',
  });
});
test('configured read invokes only the existing community MCP adapter with exact Group', async () => {
  const call = jest
    .spyOn(LeafCommunityReadClient.prototype, 'call')
    .mockResolvedValue({ synthetic: true });
  const { options } = setup('https://example.test/pms/mcp/ai-tools');
  expect(await options.readSource('764')).toEqual({ synthetic: true });
  expect(call).toHaveBeenCalledWith('leaf_get_group_users', { groupId: '764', limit: 200 });
});

test('project invitee directory is registered and uses live tenant identity and AccessRight checks', async () => {
  const {
    inviteeOptions,
    verifyUserGroupAccess,
    listProjectIdentityCandidates,
    verifyDirectoryProjectAccess,
    native,
  } = setup();

  await inviteeOptions.authorizeActor(owner, '764');
  await inviteeOptions.listIdentities(owner.tenantId, null, 21, 'elaine');
  await inviteeOptions.listAccounts(owner.tenantId, null, 21, 'elaine');
  await inviteeOptions.findNativeUser(owner.riverUserId);
  await inviteeOptions.verifyCandidateAccess({
    tenantId: owner.tenantId,
    riverUserId: '000000000000000000000001',
    leafUserId: 'leaf-user',
    groupId: '764',
    requireIdentity: true,
  });

  expect(verifyUserGroupAccess).toHaveBeenCalledWith(
    {
      tenantId: owner.tenantId,
      userId: owner.riverUserId,
      leafUserId: owner.leafUserId,
    },
    '764',
    { moduleCode: 'MODULE__PMS', capability: 'read' },
  );
  expect(listProjectIdentityCandidates).toHaveBeenCalledWith({
    tenantId: owner.tenantId,
    afterRiverUserId: null,
    limit: 21,
    search: 'elaine',
  });
  expect(native.listTenantLeafDirectoryAccounts).toHaveBeenCalledWith({
    tenantId: owner.tenantId,
    afterRiverUserId: null,
    limit: 21,
    search: 'elaine',
  });
  expect(native.findNativeUser).toHaveBeenCalledWith(owner.riverUserId);
  expect(verifyDirectoryProjectAccess).toHaveBeenCalledWith({
    tenantId: owner.tenantId,
    riverUserId: '000000000000000000000001',
    leafUserId: 'leaf-user',
    groupId: '764',
    requireIdentity: true,
  });
});
