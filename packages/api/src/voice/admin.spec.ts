import express from 'express';
import request from 'supertest';
import { createVoiceReadiness } from './readiness';
import { createVoiceAdminRouter } from './admin';

const sessionId = '12345678-1234-4234-8234-123456789abc';
const laterSessionId = '22345678-1234-4234-8234-123456789abc';

function setup(fencingV2 = false, ready: () => Promise<void> = () => Promise.resolve()) {
  const openSessionIds = new Set([sessionId]);
  const claimedSessionIds = new Set<string>();
  const engineClosedSessionIds = new Set<string>();
  const settings = {
    readGlobal: jest.fn(async () => false),
    readGroup: jest.fn(async () => false),
    setGlobal: jest.fn(async () => undefined),
    setGroup: jest.fn(async () => undefined),
  };
  const admissions = {
    listOpen: jest.fn(async () => [...openSessionIds]),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => '87654321-4321-4321-8321-abcdefabcdef'),
    claimCloseForTenant: jest.fn(async (_tenantId: string, claimedSessionId: string) => {
      if (!openSessionIds.has(claimedSessionId)) return { state: 'closed' as const };
      if (claimedSessionIds.has(claimedSessionId)) {
        return {
          state: engineClosedSessionIds.has(claimedSessionId)
            ? ('engine_confirmed' as const)
            : ('busy' as const),
        };
      }
      claimedSessionIds.add(claimedSessionId);
      return { state: 'claimed' as const, token: `claim-${claimedSessionId}` };
    }),
    markEngineClosedForTenant: jest.fn(
      async (_tenantId: string, closedSessionId: string, _token: string) => {
        engineClosedSessionIds.add(closedSessionId);
      },
    ),
    markClosedForTenant: jest.fn(
      async (_tenantId: string, closedSessionId: string, _token: string) => {
        claimedSessionIds.delete(closedSessionId);
        openSessionIds.delete(closedSessionId);
      },
    ),
    reconcileClosedForTenant: jest.fn(async (_tenantId: string, closedSessionId: string) => {
      claimedSessionIds.delete(closedSessionId);
      openSessionIds.delete(closedSessionId);
    }),
  };
  const engine = {
    capabilities: jest.fn(async () => ({
      contract_version: '1' as const,
      admission_available: true as const,
      external_answer_supported: true as const,
      media_ready: false as const,
      supported_languages: ['en'] as ['en'],
      session_ttl_seconds: 1800,
      media_join_available: true,
      status: 'WORKER_HEALTHY_NOT_CALL_READY' as const,
    })),
    status: jest.fn(async (statusSessionId: string) => ({
      contract_version: '1' as const,
      voice_session_id: statusSessionId,
      request_id: '87654321-4321-4321-8321-abcdefabcdef',
      state: engineClosedSessionIds.has(statusSessionId)
        ? ('closed' as const)
        : ('prepared' as const),
      expires_at: '2026-10-09T10:00:00Z',
      expired: false,
      media_ready: false as const,
      join_allowed: false as const,
    })),
    create: jest.fn(),
    join: jest.fn(),
    close: jest.fn(async (closedSessionId: string) => {
      engineClosedSessionIds.add(closedSessionId);
      return {
        contract_version: '1' as const,
        voice_session_id: closedSessionId,
        request_id: '87654321-4321-4321-8321-abcdefabcdef',
        state: 'closed' as const,
        expires_at: '2026-10-09T10:00:00Z',
        expired: false,
        media_ready: false as const,
        join_allowed: false as const,
      };
    }),
  };
  const fencedEngine = {
    status: jest.fn(async () => ({ owner_epoch: 0, media_close_confirmed: false })),
    claim: jest.fn(async () => ({ owner_epoch: 1, media_close_confirmed: false })),
    close: jest.fn(async () => ({ media_close_confirmed: true })),
  };
  const credentials = {
    client: jest.fn(async () => engine),
    fencedClient: jest.fn(async () => fencedEngine as never),
    save: jest.fn(async () => undefined),
    publicState: jest.fn<
      Promise<{ configured: boolean; baseUrl?: string; keyPreview?: string }>,
      [string]
    >(async () => ({ configured: false })),
  };
  const reportFailure = jest.fn();
  const app = express();
  app.use(express.json());
  app.use(
    '/voice',
    createVoiceAdminRouter({
      ready,
      tenantId: 'tenant-1',
      settings,
      credentials,
      fencingV2,
      admissions,
      reportFailure,
    }),
  );
  return {
    app,
    settings,
    admissions,
    engine,
    fencedEngine,
    credentials,
    reportFailure,
    openSessionIds,
    claimedSessionIds,
    engineClosedSessionIds,
  };
}

beforeEach(() => jest.clearAllMocks());

it('recovers the admin route after voice storage becomes ready', async () => {
  const initialize = jest
    .fn()
    .mockRejectedValueOnce(new Error('storage down'))
    .mockResolvedValue(undefined);
  const readiness = createVoiceReadiness(initialize);
  const { app, settings } = setup(false, readiness.ensure);
  const first = await request(app).get('/voice/global');
  expect(first.status).toBe(503);
  expect(settings.readGlobal).not.toHaveBeenCalled();
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 1001);
  try {
    const next = await request(app).get('/voice/global');
    expect(next.status).toBe(200);
    expect(initialize).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
    await readiness.stop();
  }
});

it('reads only the explicit Group ID setting', async () => {
  const { app, settings } = setup();
  const result = await request(app).get('/voice/groups/764');
  expect(result.status).toBe(200);
  expect(result.body).toEqual({ groupId: '764', enabled: false });
  expect(settings.readGroup).toHaveBeenCalledWith('tenant-1', '764');
  expect(result.headers['cache-control']).toBe('no-store');
});

it('never returns the service key from the Engine settings endpoint', async () => {
  const { app, credentials } = setup();
  credentials.publicState.mockResolvedValue({
    configured: true,
    baseUrl: 'https://engine/',
    keyPreview: 'Configured',
  });
  const result = await request(app).get('/voice/engine');
  expect(result.status).toBe(200);
  expect(result.body).toEqual({
    configured: true,
    baseUrl: 'https://engine/',
    keyPreview: 'Configured',
  });
  expect(JSON.stringify(result.body)).not.toContain('test-only-key');
});

it('rejects invalid Engine configuration before any write', async () => {
  const { app, credentials } = setup();
  const result = await request(app).put('/voice/engine').send({ baseUrl: 'https://engine/' });
  expect(result.status).toBe(400);
  expect(result.body).toMatchObject({ success: false, error_code: 'VOICE_ADMIN_REQUEST_INVALID' });
  expect(credentials.save).not.toHaveBeenCalled();
});

it('saves the submitted Engine key but only returns redacted configuration state', async () => {
  const { app, credentials, admissions } = setup();
  admissions.listOpen.mockResolvedValue([]);
  credentials.publicState.mockResolvedValue({
    configured: true,
    baseUrl: 'https://engine/',
    keyPreview: 'Configured',
  });
  const result = await request(app)
    .put('/voice/engine')
    .send({ baseUrl: 'https://engine/', serviceKey: 'private-test-key' });
  expect(result.status).toBe(200);
  expect(credentials.save).toHaveBeenCalledWith('tenant-1', 'https://engine/', 'private-test-key');
  expect(JSON.stringify(result.body)).not.toContain('private-test-key');
});

it('blocks credential replacement while voice sessions are active', async () => {
  const { app, credentials } = setup();
  const result = await request(app)
    .put('/voice/engine')
    .send({ baseUrl: 'https://engine/', serviceKey: 'new-private-key' });
  expect(result.status).toBe(409);
  expect(result.body.error_code).toBe('VOICE_ACTIVE_SESSIONS_BLOCK_CHANGE');
  expect(credentials.save).not.toHaveBeenCalled();
});

it('reports a failed Engine connection test without success', async () => {
  const { app, credentials } = setup();
  credentials.client.mockRejectedValue(new Error('private failure'));
  const result = await request(app).post('/voice/engine/test');
  expect(result.status).toBe(503);
  expect(result.body.success).toBe(false);
  expect(JSON.stringify(result.body)).not.toContain('private failure');
});

it('rejects an invalid Group ID and malformed body before writing', async () => {
  const { app, settings } = setup();
  const invalidGroup = await request(app).put('/voice/groups/0').send({ enabled: true });
  const invalidBody = await request(app).put('/voice/groups/764').send({ enabled: 'true' });
  expect(invalidGroup.status).toBe(400);
  expect(invalidBody.status).toBe(400);
  expect(settings.setGroup).not.toHaveBeenCalled();
});

it('disables a Group then closes its open admissions before returning success', async () => {
  const { app, settings, admissions, engine } = setup();
  const result = await request(app).put('/voice/groups/764').send({ enabled: false });
  expect(result.status).toBe(200);
  expect(settings.setGroup).toHaveBeenCalledWith('tenant-1', '764', false);
  expect(admissions.listOpen).toHaveBeenCalledWith('tenant-1', '764');
  expect(engine.close).toHaveBeenCalledWith(sessionId);
  expect(admissions.markEngineClosedForTenant).toHaveBeenCalledWith(
    'tenant-1',
    sessionId,
    `claim-${sessionId}`,
  );
  expect(admissions.markClosedForTenant).toHaveBeenCalledWith(
    'tenant-1',
    sessionId,
    `claim-${sessionId}`,
  );
  expect(settings.setGroup.mock.invocationCallOrder[0]).toBeLessThan(
    admissions.listOpen.mock.invocationCallOrder[0],
  );
});

it('uses the fenced Engine for explicitly enabled administrative close', async () => {
  const { app, engine, fencedEngine, admissions } = setup(true);
  await request(app).put('/voice/groups/764').send({ enabled: false }).expect(200);
  expect(engine.close).not.toHaveBeenCalled();
  expect(fencedEngine.claim).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'close' }));
  expect(admissions.markClosedForTenant).toHaveBeenCalledTimes(1);
});

it('retains the admission when fenced administrative close fails', async () => {
  const { app, engine, fencedEngine, admissions, openSessionIds } = setup(true);
  fencedEngine.close.mockRejectedValueOnce(new Error('remote close failed'));
  await request(app).put('/voice/groups/764').send({ enabled: false }).expect(503);
  expect(engine.close).not.toHaveBeenCalled();
  expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect([...openSessionIds]).toEqual([sessionId]);
});

it('continues revocation and keeps uncertain close claims from being repeated', async () => {
  const { app, settings, engine, admissions, openSessionIds } = setup();
  openSessionIds.add(laterSessionId);
  engine.close.mockRejectedValueOnce(new Error('private Engine detail'));
  const result = await request(app).put('/voice/groups/764').send({ enabled: false });
  expect(result.status).toBe(503);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'VOICE_REVOCATION_INCOMPLETE',
    setting_enabled: false,
    revocation_complete: false,
    write_allowed: false,
    failed_session_ids: [sessionId],
  });
  expect(JSON.stringify(result.body)).not.toContain('private Engine detail');
  expect(settings.setGroup).toHaveBeenCalledWith('tenant-1', '764', false);
  expect(engine.close).toHaveBeenNthCalledWith(1, sessionId);
  expect(engine.close).toHaveBeenNthCalledWith(2, laterSessionId);
  expect(admissions.markClosedForTenant).toHaveBeenCalledTimes(1);
  expect(admissions.markClosedForTenant).toHaveBeenCalledWith(
    'tenant-1',
    laterSessionId,
    `claim-${laterSessionId}`,
  );
  expect([...openSessionIds]).toEqual([sessionId]);

  const retry = await request(app).put('/voice/groups/764').send({ enabled: false });
  expect(retry.status).toBe(503);
  expect(retry.body.failed_session_ids).toEqual([sessionId]);
  expect(engine.close).toHaveBeenCalledTimes(2);
  expect(engine.status).not.toHaveBeenCalled();
  expect(admissions.reconcileClosedForTenant).not.toHaveBeenCalled();
  expect([...openSessionIds]).toEqual([sessionId]);
});

it('retains an uncertain revocation even when Engine state is closed', async () => {
  const { app, admissions, engine, engineClosedSessionIds, openSessionIds } = setup();
  engine.close.mockImplementationOnce(async (closedSessionId: string) => {
    engineClosedSessionIds.add(closedSessionId);
    throw new Error('response lost after Engine closed');
  });

  const result = await request(app).put('/voice/groups/764').send({ enabled: false });

  expect(result.status).toBe(503);
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(engine.status).not.toHaveBeenCalled();
  expect(admissions.reconcileClosedForTenant).not.toHaveBeenCalled();
  expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect([...openSessionIds]).toEqual([sessionId]);
});
