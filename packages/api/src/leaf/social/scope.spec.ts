import {
  createSocialGroupScopeResolver,
  createSocialRoomScopeResolver,
  createSocialSourceConversationCheck,
} from './scope';

const actor = { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' };

function fixture() {
  const request = { userId: 'user' };
  const deps = {
    context: jest.fn().mockResolvedValue(actor),
    getUserId: (req: typeof request) => req.userId,
    listProjects: jest.fn().mockResolvedValue([{ groupId: 'group-a' }]),
    canAccessProject: jest.fn().mockResolvedValue(true),
    resolveProjectGroup: jest.fn().mockImplementation(async (_actor, projectId) => projectId),
    canCreateStandalone: jest.fn().mockResolvedValue(true),
  };
  return { request, deps, resolve: createSocialRoomScopeResolver(deps) };
}

it('binds a permitted project to the authenticated session and tenant', async () => {
  const { resolve, request, deps } = fixture();
  await expect(resolve(request, 'group-a')).resolves.toEqual({
    scope: { kind: 'project', tenantId: 'tenant', projectId: 'group-a' },
    userId: 'user',
    sessionId: 'session',
  });
  expect(deps.canAccessProject).toHaveBeenCalledWith(actor, 'group-a');
});

it('keeps a project selector distinct from its trusted community mapping', async () => {
  const { resolve, request, deps } = fixture();
  deps.resolveProjectGroup.mockResolvedValue('group-a');
  await expect(resolve(request, 'project-folder')).resolves.toMatchObject({
    scope: { kind: 'project', tenantId: 'tenant', projectId: 'project-folder' },
  });
  expect(deps.canAccessProject).toHaveBeenCalledWith(actor, 'group-a');
});

it('uses the authenticated tenant for a standalone room', async () => {
  const { resolve, request, deps } = fixture();
  await expect(resolve(request)).resolves.toEqual({
    scope: { kind: 'standalone', tenantId: 'tenant' },
    userId: 'user',
    sessionId: 'session',
  });
  expect(deps.listProjects).not.toHaveBeenCalled();
});

it('does not authorize standalone rooms without a host policy', async () => {
  const f = fixture();
  f.deps.canCreateStandalone.mockResolvedValue(false);
  await expect(f.resolve(f.request)).resolves.toBeNull();
  const { canCreateStandalone: _unused, ...withoutPolicy } = f.deps;
  await expect(createSocialRoomScopeResolver(withoutPolicy)(f.request)).resolves.toBeNull();
});

it('denies an unknown project, revoked membership, or changed session', async () => {
  const f = fixture();
  await expect(f.resolve(f.request, 'other')).resolves.toBeNull();
  f.deps.canAccessProject.mockResolvedValueOnce(false);
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
  f.deps.context
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...actor, sessionId: 'other' });
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
});

it('reports only a bounded reason when the observed directory or live project check denies scope', async () => {
  const f = fixture();
  const reasons: string[] = [];
  f.deps.listProjects.mockResolvedValueOnce([]);
  await expect(
    f.resolve(f.request, 'group-a', (reason) => reasons.push(reason)),
  ).resolves.toBeNull();
  expect(reasons).toEqual(['project_directory_missing']);

  reasons.length = 0;
  f.deps.canAccessProject.mockResolvedValueOnce(false);
  await expect(
    f.resolve(f.request, 'group-a', (reason) => reasons.push(reason)),
  ).resolves.toBeNull();
  expect(reasons).toEqual(['live_project_access_denied']);
  expect(reasons.join(' ')).not.toMatch(/tenant|group-a|user|leaf|session/i);
});

it('denies when membership is revoked after the first authorization', async () => {
  const f = fixture();
  f.deps.canAccessProject.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
});

it('denies when the session changes during the final membership check', async () => {
  const f = fixture();
  f.deps.context
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...actor, sessionId: 'revoked-session' });
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
});

it('requires a trusted mapping and rejects a mapping changed during authorization', async () => {
  const f = fixture();
  f.deps.resolveProjectGroup.mockResolvedValueOnce(null);
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
  f.deps.resolveProjectGroup.mockResolvedValueOnce('group-a').mockResolvedValueOnce('group-b');
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
  const { resolveProjectGroup: _unused, ...withoutMapping } = f.deps;
  await expect(
    createSocialRoomScopeResolver(withoutMapping)(f.request, 'group-a'),
  ).resolves.toBeNull();
});

it('does not accept a changed identity or suppress a failing authority', async () => {
  const f = fixture();
  f.deps.context.mockResolvedValueOnce({ ...actor, riverUserId: 'other' });
  await expect(f.resolve(f.request, 'group-a')).resolves.toBeNull();
  f.deps.listProjects.mockRejectedValueOnce(new Error('directory unavailable'));
  await expect(f.resolve(f.request, 'group-a')).rejects.toThrow('directory unavailable');
});

it('accepts only an explicitly authorized LEAF group selector', async () => {
  const f = fixture();
  const resolve = createSocialGroupScopeResolver(f.deps);
  await expect(resolve(f.request, 'group-a')).resolves.toEqual({
    scope: { kind: 'leaf_group', tenantId: 'tenant', groupId: 'group-a' },
    userId: 'user',
    sessionId: 'session',
  });
  await expect(resolve(f.request, 'project-folder')).resolves.toBeNull();
  f.deps.canAccessProject.mockResolvedValueOnce(false);
  await expect(resolve(f.request, 'group-a')).resolves.toBeNull();
});

it('uses each user’s current membership rather than another user’s group access', async () => {
  const members = new Map([
    ['user-a', new Set(['group-a'])],
    ['user-b', new Set(['group-b'])],
  ]);
  const resolve = createSocialGroupScopeResolver({
    getUserId: (request: { userId: string }) => request.userId,
    context: async (request) => ({
      tenantId: 'tenant',
      riverUserId: request.userId,
      leafUserId: request.userId,
      sessionId: `session-${request.userId}`,
    }),
    listProjects: async () => [{ groupId: 'group-a' }, { groupId: 'group-b' }],
    canAccessProject: async (current, groupId) =>
      members.get(current.riverUserId)?.has(groupId) === true,
  });
  await expect(resolve({ userId: 'user-a' }, 'group-a')).resolves.toMatchObject({
    scope: { kind: 'leaf_group', groupId: 'group-a' },
  });
  await expect(resolve({ userId: 'user-b' }, 'group-a')).resolves.toBeNull();
  await expect(resolve({ userId: 'user-b' }, 'group-b')).resolves.toMatchObject({
    scope: { kind: 'leaf_group', groupId: 'group-b' },
  });
  members.get('user-a')?.delete('group-a');
  await expect(resolve({ userId: 'user-a' }, 'group-a')).resolves.toBeNull();
});

it('only links a currently authorized source conversation in the same group', async () => {
  const f = fixture();
  const group = createSocialGroupScopeResolver(f.deps);
  const getConversation = jest.fn().mockResolvedValue({
    state: 'READY',
    type: 'single',
    groupIds: ['group-a'],
  });
  const check = createSocialSourceConversationCheck({
    resolveGroup: group,
    context: f.deps.context,
    getConversation,
  });
  const scope = { kind: 'leaf_group', tenantId: 'tenant', groupId: 'group-a' };
  await expect(check(f.request, 'conversation', scope)).resolves.toBe(true);
  getConversation.mockResolvedValueOnce({ state: 'READY', type: 'single', groupIds: ['group-b'] });
  await expect(check(f.request, 'conversation', scope)).resolves.toBe(false);
  getConversation.mockResolvedValueOnce({
    state: 'REVOKED',
    type: 'single',
    groupIds: ['group-a'],
  });
  await expect(check(f.request, 'conversation', scope)).resolves.toBe(false);
  await expect(check(f.request, 'conversation', { ...scope, tenantId: 'other' })).resolves.toBe(
    false,
  );
  await expect(check(f.request, 'conversation', { ...scope, kind: 'project' })).resolves.toBe(
    false,
  );
});

it('rejects a source link when group access changes after loading the conversation', async () => {
  const f = fixture();
  const group = createSocialGroupScopeResolver(f.deps);
  const check = createSocialSourceConversationCheck({
    resolveGroup: group,
    context: f.deps.context,
    getConversation: async () => {
      f.deps.canAccessProject.mockResolvedValue(false);
      return { state: 'READY', type: 'single', groupIds: ['group-a'] };
    },
  });
  await expect(
    check(f.request, 'conversation', {
      kind: 'leaf_group',
      tenantId: 'tenant',
      groupId: 'group-a',
    }),
  ).resolves.toBe(false);
});
