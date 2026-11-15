import {
  createPrivateEmailAiProjectCheck,
  createPrivateEmailConversationGroupCheck,
  createPrivateEmailSelectedGroupCheck,
} from './aiProject';
import { FoundationError } from '../foundation/types';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'a'.repeat(64),
  surface: 'ai' as const,
  projectId: 'chat-project',
  conversationId: 'conversation',
};

function setup() {
  const context = jest.fn().mockResolvedValue({
    tenantId: actor.tenantId,
    riverUserId: actor.userId,
    leafUserId: 'leaf-user',
    sessionId: actor.sessionId,
  });
  const get = jest.fn().mockResolvedValue({ type: 'single', state: 'READY', groupIds: ['764'] });
  const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
  const isOwnerPrivateConversation = jest.fn().mockResolvedValue(true);
  const isEmailGroupAllowed = jest.fn().mockResolvedValue(true);
  return {
    context,
    get,
    verifyUserGroupAccess,
    isOwnerPrivateConversation,
    isEmailGroupAllowed,
    check: createPrivateEmailAiProjectCheck({
      bridge: { context },
      conversations: { get },
      foundation: { verifyUserGroupAccess },
      isOwnerPrivateConversation,
      isEmailGroupAllowed,
    }),
  };
}

it('verifies the owner workspace and the separately bound PMS group', async () => {
  const f = setup();
  await expect(f.check(actor)).resolves.toBe(true);
  expect(f.isOwnerPrivateConversation).toHaveBeenCalledWith({
    tenantId: 'tenant',
    userId: 'owner',
    projectId: 'chat-project',
    conversationId: 'conversation',
  });
  expect(f.verifyUserGroupAccess).toHaveBeenCalledWith(
    { tenantId: 'tenant', userId: 'owner', leafUserId: 'leaf-user' },
    '764',
  );
});

it('rejects a conversation group outside the Email grant even when membership is valid', async () => {
  const f = setup();
  f.isEmailGroupAllowed.mockResolvedValue(false);
  await expect(f.check(actor)).resolves.toBe(false);
  expect(f.verifyUserGroupAccess).toHaveBeenCalled();
  expect(f.isEmailGroupAllowed).toHaveBeenCalledWith(
    expect.objectContaining({ riverUserId: 'owner' }),
    '764',
  );
});

it.each([
  ['foreign session', { tenantId: 'other' }],
  ['changed user', { riverUserId: 'other' }],
  ['changed session', { sessionId: 'b'.repeat(64) }],
])('rejects %s before examining project access', async (_name, changed) => {
  const f = setup();
  f.context.mockResolvedValue({
    tenantId: 'tenant',
    riverUserId: 'owner',
    leafUserId: 'leaf-user',
    sessionId: actor.sessionId,
    ...changed,
  });
  await expect(f.check(actor)).resolves.toBe(false);
  expect(f.get).not.toHaveBeenCalled();
});

it.each([
  ['missing', null],
  ['revoked', { type: 'single', state: 'REVOKED', groupIds: ['764'] }],
  ['multiple groups', { type: 'all-group', state: 'READY', groupIds: ['764', '765'] }],
  ['empty group', { type: 'single', state: 'READY', groupIds: [''] }],
])('rejects a %s conversation binding', async (_name, room) => {
  const f = setup();
  f.get.mockResolvedValue(room);
  await expect(f.check(actor)).resolves.toBe(false);
  expect(f.verifyUserGroupAccess).not.toHaveBeenCalled();
});

it('rejects sharing and current PMS revocation', async () => {
  const f = setup();
  f.isOwnerPrivateConversation.mockResolvedValueOnce(false).mockResolvedValue(true);
  await expect(f.check(actor)).resolves.toBe(false);
  f.verifyUserGroupAccess.mockResolvedValueOnce(false);
  await expect(f.check(actor)).resolves.toBe(false);
  f.context.mockRejectedValueOnce(new FoundationError('SESSION_INVALID'));
  await expect(f.check(actor)).resolves.toBe(false);
});

it('does not hide infrastructure failures as an authorization result', async () => {
  const f = setup();
  f.get.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(f.check(actor)).rejects.toThrow('storage unavailable');
});

describe('selected PMS Project', () => {
  const context = {
    tenantId: 'tenant',
    riverUserId: 'owner',
    leafUserId: 'leaf-user',
    sessionId: actor.sessionId,
  };
  const room = { type: 'single', state: 'READY', groupIds: ['764'] };

  it('allows a non-pilot user only in the selected single Project', async () => {
    const getSavedRoom = jest.fn().mockResolvedValue(room);
    const authorizeProject = jest.fn();
    const check = createPrivateEmailSelectedGroupCheck({
      foundation: { getSavedRoom },
      pilot: { mailboxAddressForOwner: () => undefined, authorizeProject },
    });
    await expect(check(context, '764')).resolves.toBe(true);
    await expect(check(context, '765')).resolves.toBe(false);
    expect(authorizeProject).not.toHaveBeenCalled();
  });

  it.each([
    ['no selection', null],
    ['revoked selection', { ...room, state: 'REVOKED' }],
    ['multiple groups', { ...room, type: 'all-group', groupIds: ['764', '765'] }],
  ])('denies %s', async (_name, selected) => {
    const check = createPrivateEmailSelectedGroupCheck({
      foundation: { getSavedRoom: jest.fn().mockResolvedValue(selected) },
    });
    await expect(check(context, '764')).resolves.toBe(false);
  });

  it('retains the specific pilot Project grant and propagates its rejection', async () => {
    const authorizeProject = jest
      .fn()
      .mockRejectedValue(new FoundationError('LEAF_FEATURE_DENIED'));
    const check = createPrivateEmailSelectedGroupCheck({
      foundation: { getSavedRoom: jest.fn().mockResolvedValue(room) },
      pilot: { mailboxAddressForOwner: () => 'owner@example.test', authorizeProject },
    });
    await expect(check(context, '764')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
    expect(authorizeProject).toHaveBeenCalledWith(context, '764');
  });
});

it('authorizes a no-chat-folder private conversation only through its unchanged PMS Group binding', async () => {
  const f = setup();
  const privateActor = { ...actor, projectId: null };
  await expect(f.check(privateActor)).resolves.toBe(true);
  expect(f.verifyUserGroupAccess).toHaveBeenCalledWith(
    expect.objectContaining({ userId: actor.userId }),
    '764',
  );
  f.verifyUserGroupAccess.mockResolvedValue(false);
  await expect(f.check(privateActor)).resolves.toBe(false);
});

it.each([
  ['missing binding', null],
  ['all-group with only one group', { type: 'all-group', state: 'READY', groupIds: ['764'] }],
  ['revoked single group', { type: 'single', state: 'REVOKED', groupIds: ['764'] }],
])(
  'does not infer personal Email authorization from no chat folder and %s',
  async (_case, room) => {
    const f = setup();
    f.get.mockResolvedValue(room);
    await expect(f.check({ ...actor, projectId: null })).resolves.toBe(false);
    expect(f.verifyUserGroupAccess).not.toHaveBeenCalled();
  },
);

it.each(['same', 'different', 'missing', 'revoked', 'selection-changed'])(
  'admits first-turn only against its captured PMS conversation Group: %s',
  async (state) => {
    const room =
      state === 'missing'
        ? null
        : { type: 'single', state: 'READY', groupIds: [state === 'different' ? '999' : '764'] };
    const get = jest.fn().mockResolvedValue(room);
    const membership = jest.fn().mockResolvedValue(state !== 'revoked');
    const check = createPrivateEmailConversationGroupCheck({
      conversations: { get },
      foundation: { verifyUserGroupAccess: membership },
      isEmailGroupAllowed: async () => state !== 'selection-changed',
    });
    const context = {
      tenantId: actor.tenantId,
      riverUserId: actor.userId,
      leafUserId: 'leaf-user',
      sessionId: actor.sessionId,
    };
    await expect(check(context, actor.conversationId, '764')).resolves.toBe(state === 'same');
    if (['different', 'missing', 'selection-changed'].includes(state))
      expect(membership).not.toHaveBeenCalled();
  },
);
