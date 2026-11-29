import { createMatterHost } from './host';

const context = {
  owner: {
    tenantId: 'tenant-a',
    riverUserId: 'user-a',
    leafUserId: 'leaf-a',
    sessionId: 'session-a',
  },
  projectId: 'project-a',
};

function setup(
  overrides: {
    sourceAccess?: jest.Mock;
    enqueueMatterPending?: jest.Mock;
  } = {},
) {
  const sourceAccess = overrides.sourceAccess ?? jest.fn().mockResolvedValue(context);
  const enqueueMatterPending =
    overrides.enqueueMatterPending ?? jest.fn().mockResolvedValue({ pendingId: 'pending-a' });
  const host = createMatterHost({
    sourceInstance: 'riverchat-local',
    sourceAccess,
    pending: { enqueueMatterPending } as never,
    call: jest.fn(),
  });
  return { host, sourceAccess, enqueueMatterPending };
}

const input = {
  conversationId: 'conversation-a',
  sourceMessageId: 'message-a',
  responseMessageId: 'response-a',
  target: 'project' as const,
  policy: { minimumScore: 3, segmentIdleTimeoutHours: 24 },
  observation: {
    kind: 'intent' as const,
    title: 'Explore business partnership',
    intentSummary: 'Explore potential partnership opportunities',
    metaScore: 4,
    importanceScore: 5,
    boundary: 'continue' as const,
  },
  expectedProject: 'project-a',
};

it('classifies admission failures without exposing source or database errors', async () => {
  const sourceAccess = jest.fn().mockRejectedValue(new Error('private session detail'));
  const authFixture = setup({ sourceAccess });
  await expect(authFixture.host.admit({} as never, input)).rejects.toMatchObject({
    name: 'MatterAdmissionError',
    failure: 'SOURCE_AUTH_UNAVAILABLE',
    message: 'MATTER_ADMISSION_SOURCE_AUTH_UNAVAILABLE',
  });

  const scopeFixture = setup();
  await expect(
    scopeFixture.host.admit({} as never, { ...input, expectedProject: 'project-b' }),
  ).rejects.toMatchObject({
    failure: 'PROJECT_CONTEXT_CHANGED',
  });
  expect(scopeFixture.enqueueMatterPending).not.toHaveBeenCalled();

  const enqueueMatterPending = jest.fn().mockRejectedValue(new Error('private database detail'));
  const storeFixture = setup({ enqueueMatterPending });
  await expect(storeFixture.host.admit({} as never, input)).rejects.toMatchObject({
    name: 'MatterAdmissionError',
    failure: 'PENDING_STORE_UNAVAILABLE',
    message: 'MATTER_ADMISSION_PENDING_STORE_UNAVAILABLE',
  });
  expect(enqueueMatterPending).toHaveBeenCalledTimes(1);
});

it('preserves the pending conflict as a safe admission classification', async () => {
  const enqueueMatterPending = jest
    .fn()
    .mockRejectedValue(
      Object.assign(new Error('matter pending conflict'), { name: 'MatterPendingConflictError' }),
    );
  const fixture = setup({ enqueueMatterPending });
  await expect(fixture.host.admit({} as never, input)).rejects.toMatchObject({
    failure: 'PENDING_CONFLICT',
  });
});
