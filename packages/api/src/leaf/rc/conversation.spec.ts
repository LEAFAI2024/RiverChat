import type { Request } from 'express';
import { createRcConversationVerifier, matchesRcProjectScope } from './conversation';

const actor = {
  tenantId: 'tenant-a',
  riverUserId: 'user-a',
  leafUserId: 'leaf-a',
  sessionId: 'session-a',
};
const assignment = {
  id: 'rc-a',
  tenantId: 'tenant-a',
  projectId: 'project-a',
  holderId: 'user-a',
  version: 1,
};
const binding = {
  tenantId: 'tenant-a',
  conversationId: 'conversation-a',
  rcId: 'rc-a',
  projectId: 'project-a',
  sourceUserId: 'user-a',
};
const request = { get: (name: string) => (name === 'X-LEAF-RC-ID' ? 'rc-a' : '1') } as Request;
const requestWithoutSelection = { get: () => undefined } as unknown as Request;

it('requires a new RC chat to use exactly the assigned single Group', () => {
  expect(matchesRcProjectScope({ type: 'single', groupIds: ['project-a'] }, 'project-a')).toBe(true);
  expect(matchesRcProjectScope({ type: 'single', groupIds: ['project-b'] }, 'project-a')).toBe(false);
  expect(matchesRcProjectScope({ type: 'all-group', groupIds: ['project-a'] }, 'project-a')).toBe(
    false,
  );
  expect(matchesRcProjectScope(undefined, 'project-a')).toBe(false);
});

function setup() {
  const deps = {
    context: jest.fn(async () => ({ ...actor })),
    getById: jest.fn(async () => ({ ...assignment })),
    canAccessProject: jest.fn(async () => true),
    findBinding: jest.fn(async () => ({ ...binding })),
  };
  return { deps, verify: createRcConversationVerifier(deps) };
}

it('accepts the matching RC, project and tenant with trusted source provenance', async () => {
  const { verify } = setup();
  await expect(verify(request, 'conversation-a')).resolves.toEqual({ ok: true, binding });
});

it('restores the RC context from trusted binding when reopening after selection cache is lost', async () => {
  const { verify, deps } = setup();
  await expect(verify(requestWithoutSelection, 'conversation-a')).resolves.toEqual({
    ok: true,
    binding,
  });
  expect(deps.getById).toHaveBeenCalledWith('tenant-a', 'rc-a');
  expect(deps.canAccessProject).toHaveBeenCalledWith(actor, 'project-a');
});

it('does not use binding restoration when the RC assignment has moved to another holder', async () => {
  const { verify, deps } = setup();
  deps.getById.mockResolvedValue({ ...assignment, holderId: 'user-b', version: 2 });
  await expect(verify(requestWithoutSelection, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
});

it.each([
  { rcId: 'rc-b' },
  { projectId: 'project-b' },
  { sourceUserId: '' },
  { sourceUserId: 'user-b' },
  { tenantId: 'tenant-b' },
  { conversationId: 'conversation-b' },
])('rejects a mismatched binding %p', async (change) => {
  const { deps, verify } = setup();
  deps.findBinding.mockResolvedValue({ ...binding, ...change });
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
});

it('denies a new holder access to the previous holder\'s private conversation', async () => {
  const { deps, verify } = setup();
  deps.context.mockResolvedValue({ ...actor, riverUserId: 'user-b', leafUserId: 'leaf-b' });
  deps.getById.mockResolvedValue({ ...assignment, holderId: 'user-b', version: 1 });
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
  expect(deps.canAccessProject).toHaveBeenCalled();
});

it('denies the new holder when their LEAF project access is missing', async () => {
  const { deps, verify } = setup();
  deps.context.mockResolvedValue({ ...actor, riverUserId: 'user-b', leafUserId: 'leaf-b' });
  deps.getById.mockResolvedValue({ ...assignment, holderId: 'user-b', version: 1 });
  deps.canAccessProject.mockResolvedValue(false);
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
});

it('fails closed when the current actor changes during the request', async () => {
  const { deps, verify } = setup();
  deps.findBinding.mockImplementation(async () => {
    deps.context.mockResolvedValue({ ...actor, riverUserId: 'user-b' });
    return { ...binding };
  });
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
});

it('fails closed when the assignment version changes during lookup', async () => {
  const { deps, verify } = setup();
  deps.findBinding.mockImplementation(async () => {
    deps.getById.mockResolvedValue({ ...assignment, version: 2 });
    return { ...binding };
  });
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'RC_ASSIGNMENT_CHANGED',
  });
});

it('rejects access after project permission is revoked', async () => {
  const { deps, verify } = setup();
  deps.canAccessProject.mockResolvedValue(false);
  await expect(verify(request, 'conversation-a')).resolves.toEqual({
    ok: false,
    error: 'FORBIDDEN',
  });
  expect(deps.findBinding).toHaveBeenCalledWith('tenant-a', 'conversation-a');
});
