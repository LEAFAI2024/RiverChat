import express from 'express';
import request from 'supertest';
import type { WhatsAppCompanyLineAdminOptions } from './admin';
import { createWhatsAppCompanyLineAdminRouter } from './admin';

const tenantA = 'tenant-a';
const tenantB = 'tenant-b';
const projectA = '764';
const projectB = '765';
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const leafUserId = 'leaf-user-a';
const actorId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const assistantOne = 'assistant-one';
const assistantTwo = 'assistant-two';
const rejectedEnableCases: Array<
  [
    string,
    {
      view: boolean;
      use: boolean;
      assistantAvailable: boolean;
      identityResolved: boolean;
      status: number;
      errorCode: string;
    },
  ]
> = [
  [
    'VIEW is missing',
    {
      view: false,
      use: true,
      assistantAvailable: true,
      identityResolved: true,
      status: 403,
      errorCode: 'PROJECT_ASSISTANT_USER_PERMISSION_REQUIRED',
    },
  ],
  [
    'USE is missing',
    {
      view: true,
      use: false,
      assistantAvailable: true,
      identityResolved: true,
      status: 403,
      errorCode: 'PROJECT_ASSISTANT_USER_PERMISSION_REQUIRED',
    },
  ],
  [
    'assistant is unavailable',
    {
      view: true,
      use: true,
      assistantAvailable: false,
      identityResolved: false,
      status: 404,
      errorCode: 'PROJECT_ASSISTANT_NOT_FOUND',
    },
  ],
  [
    'target identity is unresolved',
    {
      view: false,
      use: false,
      assistantAvailable: true,
      identityResolved: false,
      status: 503,
      errorCode: 'PROJECT_ASSISTANT_IDENTITY_UNAVAILABLE',
    },
  ],
];

const assignment = (input: {
  tenantId: string;
  groupId: string;
  assistantId: string;
  assigned: boolean;
  enabled: boolean;
  revision: number;
}) => ({
  ...input,
  riverUserId: userId,
  updatedByUserId: actorId,
  updatedAt: '2026-11-25T00:00:00.000Z',
});

function setup(
  input: {
    allowed?: boolean;
    tenantId?: string;
    permissions?: {
      view: boolean;
      use: boolean;
      assistantAvailable: boolean;
      identityResolved: boolean;
    };
  } = {},
) {
  const tenantId = input.tenantId ?? tenantA;
  const members = new Map([
    [
      `${tenantA}:${projectA}`,
      [{ riverUserId: userId, leafUserId: leafUserId, displayName: 'Alex' }],
    ],
    [
      `${tenantB}:${projectA}`,
      [
        {
          riverUserId: 'cccccccccccccccccccccccc',
          leafUserId: 'leaf-user-b',
          displayName: 'Blair',
        },
      ],
    ],
    [
      `${tenantA}:${projectB}`,
      [
        {
          riverUserId: 'dddddddddddddddddddddddd',
          leafUserId: 'leaf-user-c',
          displayName: 'Casey',
        },
      ],
    ],
  ]);
  const rows = new Map<string, ReturnType<typeof assignment>>();
  const key = (scopeTenant: string, groupId: string, targetUserId: string, assistantId: string) =>
    `${scopeTenant}:${groupId}:${targetUserId}:${assistantId}`;
  const store = {
    listMembers: jest.fn(
      async (scopeTenant: string, groupId: string) =>
        members.get(`${scopeTenant}:${groupId}`) ?? [],
    ),
    listAssignments: jest.fn(async (scopeTenant: string, groupId: string) =>
      [...rows.values()].filter((row) => row.tenantId === scopeTenant && row.groupId === groupId),
    ),
    listEvents: jest.fn(async () => []),
    setAssignment: jest.fn(
      async (value: {
        tenantId: string;
        groupId: string;
        riverUserId: string;
        assistantId: string;
        assigned: boolean;
        enabled: boolean;
        expectedRevision: number;
        changedByUserId: string;
        reason: string;
        eventId: string;
      }) => {
        const row = assignment({
          tenantId: value.tenantId,
          groupId: value.groupId,
          assistantId: value.assistantId,
          assigned: value.assigned,
          enabled: value.enabled,
          revision: value.expectedRevision + 1,
        });
        rows.set(key(value.tenantId, value.groupId, value.riverUserId, value.assistantId), row);
        return row;
      },
    ),
  };
  const candidates = [
    { assistantId: assistantOne, name: 'Assistant One' },
    { assistantId: assistantTwo, name: 'Assistant Two' },
  ];
  const authorizeProjectAssistantAssignments = jest.fn(async () => input.allowed ?? true);
  const verifyProjectAssistantMembership = jest.fn(
    async (value: { tenantId: string; groupId: string; riverUserId: string; leafUserId: string }) =>
      value.tenantId === tenantA &&
      value.groupId === projectA &&
      value.riverUserId === userId &&
      value.leafUserId === leafUserId,
  );
  const getProjectAssistantPermissions = jest.fn(
    async ({ assistantId }: { assistantId: string }) => {
      if (input.permissions) return input.permissions;
      if (assistantId === 'deleted-assistant') {
        return { view: false, use: false, assistantAvailable: false, identityResolved: false };
      }
      if (assistantId === assistantOne) {
        return { view: false, use: false, assistantAvailable: true, identityResolved: true };
      }
      return { view: true, use: true, assistantAvailable: true, identityResolved: true };
    },
  );
  const options = {
    resolveTrustedContext: async () => ({ tenantId, actorUserId: actorId }),
    authorize: async () => true,
    authorizeProjectAssistantAssignments,
    projectAssistantAssignments: store,
    listProjectAssistantCandidates: async () => candidates,
    resolveProjectAssistant: async (requestedTenant: string, assistantId: string) =>
      requestedTenant === tenantA && candidates.some((item) => item.assistantId === assistantId)
        ? { assistantId, name: 'Assistant', resourceId: `mongo-${assistantId}` }
        : null,
    getProjectAssistantPermissions,
    verifyProjectAssistantMembership,
  } as unknown as WhatsAppCompanyLineAdminOptions;
  const app = express();
  app.use(express.json(), createWhatsAppCompanyLineAdminRouter(options));
  return {
    app,
    store,
    authorizeProjectAssistantAssignments,
    verifyProjectAssistantMembership,
    getProjectAssistantPermissions,
  };
}

describe('Project × User × Assistant admin API', () => {
  it('returns multiple assignments, stable IDs, and explicit VIEW/USE status', async () => {
    const { app, store } = setup();
    store.listAssignments.mockResolvedValue([
      assignment({
        tenantId: tenantA,
        groupId: projectA,
        assistantId: assistantOne,
        assigned: true,
        enabled: true,
        revision: 2,
      }),
      assignment({
        tenantId: tenantA,
        groupId: projectA,
        assistantId: assistantTwo,
        assigned: true,
        enabled: false,
        revision: 1,
      }),
    ]);

    const response = await request(app)
      .get(`/projects/${projectA}/assistant-assignments`)
      .expect(200);

    expect(store.listMembers).toHaveBeenCalledWith(tenantA, projectA);
    expect(response.body).toMatchObject({
      groupId: projectA,
      sourceCoverage: 'verified_foundation_identity_and_active_membership',
      members: [
        {
          riverUserId: userId,
          leafUserId,
          assistants: [
            {
              assistantId: assistantOne,
              assigned: true,
              enabled: true,
              permission: {
                view: false,
                use: false,
                assistantAvailable: true,
                identityResolved: true,
              },
            },
            {
              assistantId: assistantTwo,
              assigned: true,
              enabled: false,
              permission: {
                view: true,
                use: true,
                assistantAvailable: true,
                identityResolved: true,
              },
            },
          ],
        },
      ],
    });
  });

  it('isolates Project and tenant keys when reading assignments', async () => {
    const first = setup({ tenantId: tenantA });
    const second = setup({ tenantId: tenantB });

    const projectAResult = await request(first.app)
      .get(`/projects/${projectA}/assistant-assignments`)
      .expect(200);
    const projectBResult = await request(first.app)
      .get(`/projects/${projectB}/assistant-assignments`)
      .expect(200);
    const tenantBResult = await request(second.app)
      .get(`/projects/${projectA}/assistant-assignments`)
      .expect(200);

    expect(projectAResult.body.members[0].riverUserId).toBe(userId);
    expect(projectAResult.body.members[0].assistants).toEqual([]);
    expect(projectBResult.body.members[0].riverUserId).toBe('dddddddddddddddddddddddd');
    expect(tenantBResult.body.members[0].riverUserId).toBe('cccccccccccccccccccccccc');
    expect(first.store.listAssignments).toHaveBeenCalledWith(tenantA, projectB);
    expect(second.store.listAssignments).toHaveBeenCalledWith(tenantB, projectA);
  });

  it('preserves deleted assistant IDs as unavailable with no effective VIEW/USE status', async () => {
    const { app, store } = setup();
    store.listAssignments.mockResolvedValue([
      assignment({
        tenantId: tenantA,
        groupId: projectA,
        assistantId: 'deleted-assistant',
        assigned: true,
        enabled: true,
        revision: 2,
      }),
    ]);

    const response = await request(app)
      .get(`/projects/${projectA}/assistant-assignments`)
      .expect(200);

    expect(response.body.members[0].assistants).toEqual([
      expect.objectContaining({
        assistantId: 'deleted-assistant',
        assigned: true,
        enabled: true,
        permission: {
          view: false,
          use: false,
          assistantAvailable: false,
          identityResolved: false,
        },
      }),
    ]);
  });

  it('writes an enabled assignment only after member verification and target-user VIEW/USE checks', async () => {
    const { app, store, verifyProjectAssistantMembership, getProjectAssistantPermissions } =
      setup();

    const response = await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantTwo}`)
      .send({
        assigned: true,
        enabled: true,
        expectedRevision: 0,
        reason: 'Approved by project owner',
      })
      .expect(200);

    expect(verifyProjectAssistantMembership).toHaveBeenCalledWith({
      tenantId: tenantA,
      groupId: projectA,
      riverUserId: userId,
      leafUserId,
    });
    expect(store.setAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: tenantA,
        groupId: projectA,
        riverUserId: userId,
        assistantId: assistantTwo,
        assigned: true,
        enabled: true,
        expectedRevision: 0,
        changedByUserId: actorId,
        reason: 'Approved by project owner',
      }),
    );
    expect(response.body).toMatchObject({
      auditRecorded: true,
      assignment: { assigned: true, enabled: true },
    });
    expect(getProjectAssistantPermissions).toHaveBeenCalledWith({
      tenantId: tenantA,
      riverUserId: userId,
      leafUserId,
      assistantId: assistantTwo,
    });
  });

  it.each(rejectedEnableCases)(
    'rejects enabled assignments when %s without writing assignment or audit',
    async (_case, permissions) => {
      const { status, errorCode, ...targetPermissions } = permissions;
      const { app, store } = setup({ permissions: targetPermissions });

      const response = await request(app)
        .put(`/projects/${projectA}/users/${userId}/assistants/${assistantOne}`)
        .send({
          assigned: true,
          enabled: true,
          expectedRevision: 0,
          reason: 'Approved by project owner',
        })
        .expect(status);

      expect(response.body).toMatchObject({ success: false, write_allowed: false });
      expect(response.body.error_code).toBe(errorCode);
      expect(store.setAssignment).not.toHaveBeenCalled();
    },
  );

  it('rejects missing membership identity before permission checks or assignment writes', async () => {
    const { app, store, getProjectAssistantPermissions } = setup();
    store.listMembers.mockResolvedValue([]);

    const response = await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantTwo}`)
      .send({ assigned: true, enabled: true, expectedRevision: 0, reason: 'Test' })
      .expect(403);

    expect(response.body.error_code).toBe('PROJECT_MEMBERSHIP_REQUIRED');
    expect(getProjectAssistantPermissions).not.toHaveBeenCalled();
    expect(store.setAssignment).not.toHaveBeenCalled();
  });

  it('rejects an ambiguous Project identity mapping instead of selecting the first row', async () => {
    const { app, store, verifyProjectAssistantMembership, getProjectAssistantPermissions } =
      setup();
    store.listMembers.mockResolvedValue([
      { riverUserId: userId, leafUserId, displayName: 'Alex' },
      { riverUserId: userId, leafUserId: 'leaf-user-other', displayName: 'Alex alternate' },
    ]);

    const response = await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantTwo}`)
      .send({ assigned: true, enabled: true, expectedRevision: 0, reason: 'Test' })
      .expect(503);

    expect(response.body.error_code).toBe('PROJECT_ASSISTANT_IDENTITY_AMBIGUOUS');
    expect(verifyProjectAssistantMembership).not.toHaveBeenCalled();
    expect(getProjectAssistantPermissions).not.toHaveBeenCalled();
    expect(store.setAssignment).not.toHaveBeenCalled();
  });

  it('allows assigned-but-disabled state while target-user assistant permissions are missing', async () => {
    const { app, store, getProjectAssistantPermissions } = setup();

    await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantOne}`)
      .send({
        assigned: true,
        enabled: false,
        expectedRevision: 0,
        reason: 'Pending assistant access grant',
      })
      .expect(200);

    expect(store.setAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ assigned: true, enabled: false }),
    );
    expect(getProjectAssistantPermissions).not.toHaveBeenCalled();
  });

  it('rejects disabled assignments being enabled and refuses writes without both management scopes', async () => {
    const invalid = setup();
    await request(invalid.app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantOne}`)
      .send({ assigned: false, enabled: true, expectedRevision: 0, reason: 'Invalid state' })
      .expect(400);
    expect(invalid.store.setAssignment).not.toHaveBeenCalled();

    const denied = setup({ allowed: false });
    await request(denied.app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantOne}`)
      .send({ assigned: true, enabled: false, expectedRevision: 0, reason: 'Denied change' })
      .expect(403);
    expect(denied.store.setAssignment).not.toHaveBeenCalled();
    expect(denied.verifyProjectAssistantMembership).not.toHaveBeenCalled();
  });

  it('allows an unavailable assistant assignment to be disabled and unassigned', async () => {
    const { app, store } = setup();
    store.listAssignments.mockResolvedValue([
      assignment({
        tenantId: tenantA,
        groupId: projectA,
        assistantId: 'deleted-assistant',
        assigned: true,
        enabled: true,
        revision: 4,
      }),
    ]);

    const response = await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/deleted-assistant`)
      .send({
        assigned: false,
        enabled: false,
        expectedRevision: 4,
        reason: 'Assistant removed from this tenant',
      })
      .expect(200);

    expect(store.setAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantId: 'deleted-assistant',
        assigned: false,
        enabled: false,
        expectedRevision: 4,
      }),
    );
    expect(response.body.assignment).toMatchObject({ assigned: false, enabled: false });
  });

  it('requires a current verified Project member and tenant-scoped assistant ID', async () => {
    const { app, store, verifyProjectAssistantMembership } = setup();
    verifyProjectAssistantMembership.mockResolvedValue(false);

    await request(app)
      .put(`/projects/${projectA}/users/${userId}/assistants/${assistantOne}`)
      .send({ assigned: true, enabled: false, expectedRevision: 0, reason: 'Membership expired' })
      .expect(403);
    expect(store.setAssignment).not.toHaveBeenCalled();

    const tenantScoped = setup();
    await request(tenantScoped.app)
      .put(`/projects/${projectA}/users/${userId}/assistants/not-in-tenant`)
      .send({ assigned: true, enabled: false, expectedRevision: 0, reason: 'Wrong tenant agent' })
      .expect(404);
    expect(tenantScoped.store.setAssignment).not.toHaveBeenCalled();
  });
});
