import { createMatterAssistantRuntimePort } from './assistantRuntime';

const matterId = '00000000-0000-4000-8000-000000000001';
const context = {
  owner: { tenantId: 'tenant', riverUserId: 'actor', leafUserId: 'leaf', sessionId: 'session' },
  scope: { type: 'community' as const, id: '764', sourceInstance: 'leaf-instance' },
};
const candidate = {
  item: { id: matterId, title: 'Review lift repair', status: 'open' as const, version: 2 },
  intentSummary: 'Review the lift repair report',
  metaScore: 4,
  importanceScore: 5,
};

function createPort() {
  const authorize = jest.fn().mockResolvedValue(undefined);
  const resolve = jest.fn().mockResolvedValue(context);
  const projectCandidates = jest.fn().mockResolvedValue([candidate]);
  return {
    port: createMatterAssistantRuntimePort({
      authorize,
      resolve,
      call: jest.fn(),
      projectCandidates,
    }),
    authorize,
    resolve,
    projectCandidates,
  };
}

it('lists only source-verified candidates and rechecks context and sources', async () => {
  const { port, authorize, resolve, projectCandidates } = createPort();

  await expect(port.list('project')).resolves.toEqual({
    status: 200,
    body: {
      items: [{ id: matterId, title: 'Review lift repair', status: 'open', version: 2 }],
      total: 1,
      open: 1,
      nextCursor: null,
    },
  });
  expect(authorize).toHaveBeenNthCalledWith(1, 'read', 'project');
  expect(authorize).toHaveBeenNthCalledWith(2, 'read', 'project');
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(projectCandidates).toHaveBeenCalledTimes(2);
});

it('returns source-backed intent and both scores only while its source remains authorized', async () => {
  const { port } = createPort();

  await expect(port.read('project', matterId)).resolves.toMatchObject({
    status: 200,
    body: {
      id: matterId,
      intentSummary: 'Review the lift repair report',
      metaScore: 4,
      importanceScore: 5,
    },
  });
});

it('fails closed when the source authorization changes during a list read', async () => {
  const { port, projectCandidates } = createPort();
  projectCandidates.mockResolvedValueOnce([candidate]).mockResolvedValueOnce([]);

  await expect(port.list('project')).rejects.toMatchObject({
    code: 'MATTER_SOURCE_ACCESS_CHANGED',
  });
});

it('does not read candidate sources when Matter permission is denied', async () => {
  const denied = createPort();
  denied.authorize.mockRejectedValue(new Error('LEAF_FEATURE_DENIED'));

  await expect(denied.port.list('personal')).rejects.toThrow('LEAF_FEATURE_DENIED');
  expect(denied.projectCandidates).not.toHaveBeenCalled();
});
