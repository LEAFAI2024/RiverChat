import type { Request } from 'express';
import { createRcHistoryRestriction } from './history';

const actor = { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' };
const assignment = {
  id: 'rc-a',
  tenantId: 'tenant',
  holderId: 'user',
  projectId: 'group',
  version: 1,
};
const request = { get: (name: string) => (name === 'X-LEAF-RC-ID' ? 'rc-a' : '1') } as Request;

function setup() {
  const deps = {
    context: jest.fn(async () => ({ ...actor })),
    getById: jest.fn(async () => ({ ...assignment })),
    canAccessProject: jest.fn(async () => true),
    listStorageBindingsForActor: jest.fn(
      async (): Promise<{ conversationId: string; storageOwnerId: string }[] | null> => [
        { conversationId: 'chat-a', storageOwnerId: 'native-user-a' },
      ],
    ),
    listInaccessibleIds: jest.fn(async () => ['chat-b']),
    getNativeUserId: jest.fn(() => 'native-user-a'),
  };
  return { deps, restrict: createRcHistoryRestriction(deps) };
}

it('returns only the bound candidates for the authenticated selection', async () => {
  const { deps, restrict } = setup();
  await expect(restrict(request, actor)).resolves.toEqual({
    ids: ['chat-a'],
    mode: 'include',
    scopeKey: JSON.stringify([
      'rc-a',
      'group',
      1,
      [{ conversationId: 'chat-a', storageOwnerId: 'native-user-a' }],
    ]),
    storageBindings: [{ conversationId: 'chat-a', storageOwnerId: 'native-user-a' }],
  });
  expect(deps.listStorageBindingsForActor).toHaveBeenCalledWith(actor, 'rc-a', 1);
});

it('keeps only currently inaccessible RC chats out of ordinary history', async () => {
  const { deps, restrict } = setup();
  const noSelection = { get: () => undefined } as unknown as Request;
  await expect(restrict(noSelection, actor)).resolves.toEqual({
    ids: ['chat-b'],
    mode: 'exclude',
    scopeKey: 'unselected',
  });
  expect(deps.listInaccessibleIds).toHaveBeenCalledWith(actor, 'native-user-a');
  expect(deps.listStorageBindingsForActor).not.toHaveBeenCalled();
});

it('fails closed when the authenticated user changes', async () => {
  const { deps, restrict } = setup();
  deps.context.mockResolvedValue({ ...actor, riverUserId: 'other' });
  await expect(restrict(request, actor)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(deps.listStorageBindingsForActor).not.toHaveBeenCalled();
});

it('rejects a different session during RC resolution for the same user', async () => {
  const { deps, restrict } = setup();
  deps.context.mockResolvedValueOnce({ ...actor });
  deps.context.mockResolvedValue({ ...actor, sessionId: 'other-session' });
  await expect(restrict(request, actor)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(deps.listStorageBindingsForActor).not.toHaveBeenCalled();
});

it('rejects a session change at the resolver recheck', async () => {
  const { deps, restrict } = setup();
  deps.context.mockResolvedValueOnce({ ...actor }).mockResolvedValueOnce({ ...actor });
  deps.context.mockResolvedValue({ ...actor, sessionId: 'other-session' });
  await expect(restrict(request, actor)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(deps.listStorageBindingsForActor).not.toHaveBeenCalled();
});

it('does not fall back to unrestricted history for an invalid selection', async () => {
  const { deps, restrict } = setup();
  deps.canAccessProject.mockResolvedValue(false);
  await expect(restrict(request, actor)).rejects.toMatchObject({
    code: 'CONVERSATION_SCOPE_NOT_USABLE',
  });
  expect(deps.listStorageBindingsForActor).not.toHaveBeenCalled();
});

it('rejects a selection invalidated before the database lookup', async () => {
  const { deps, restrict } = setup();
  deps.listStorageBindingsForActor.mockResolvedValue(null);
  await expect(restrict(request, actor)).rejects.toMatchObject({
    code: 'CONVERSATION_SCOPE_NOT_USABLE',
  });
});
