import { SYSTEM_TENANT_ID, tenantStorage } from '@librechat/data-schemas';
import type { UsageMetricsSnapshot } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { createAdminUsageHandlers } from './usage';

function createResponse() {
  const response = {
    status: jest.fn(),
    json: jest.fn(),
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response as unknown as Response & typeof response;
}

function createRequest(query: Record<string, unknown> = {}, tenantId = 'tenant-1') {
  return {
    query,
    user: { tenantId },
    config: { transactions: { enabled: true } },
  } as unknown as ServerRequest;
}

function createSnapshot(): UsageMetricsSnapshot {
  return {
    tenantId: 'tenant-1',
    scope: 'tenant',
    currency: 'USD',
    period: {
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-08T00:00:00.000Z',
      timeZone: 'UTC',
    },
    source: 'recorded_transactions',
    estimated: true,
    estimatedCostUsd: 1,
    partialEstimatedCostUsd: 1,
    inputTokens: 2,
    outputTokens: 3,
    transactionRows: 2,
    unpricedRows: 0,
    activity: {
      usersWithRecordedTokenUsage: 1,
      conversationsWithRecordedTokenUsage: 1,
    },
    breakdowns: {
      users: [],
      usersTruncated: false,
      models: [],
      modelsTruncated: false,
      days: [],
      groups: [],
      groupsTruncated: false,
      contexts: [],
      capabilities: [],
      capabilitiesTruncated: false,
      sourceBreakdowns: [],
      workloadRounds: [],
      capabilityDays: [],
      subjects: [],
      subjectsTruncated: false,
      executions: [],
      executionsTruncated: false,
      modelCalls: [],
      modelCallJobs: [],
      toolCalls: [],
      toolCallsHasMore: false,
      modelCallJobsPage: 0,
      modelCallJobsHasMore: false,
      unassignedToJob: {
        estimatedCostUsd: 0,
        partialEstimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        transactionRows: 0,
        unpricedRows: 0,
      },
      modelCallsPage: 0,
      modelCallsPageSize: 25,
      modelCallsHasMore: false,
      multiGroupScope: {
        estimatedCostUsd: 0,
        partialEstimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        transactionRows: 0,
        unpricedRows: 0,
      },
      unattributed: {
        estimatedCostUsd: 0,
        partialEstimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        transactionRows: 0,
        unpricedRows: 0,
      },
    },
  };
}

function createHandlers(
  getUsageMetrics: jest.Mock,
  strictTenantIsolation = false,
  allowSystemUsageScope = false,
) {
  return createAdminUsageHandlers({
    getUsageMetrics,
    strictTenantIsolation,
    allowSystemUsageScope,
    now: () => new Date('2026-10-20T09:00:00.000Z'),
  });
}

function runWithRequestTenant<T>(req: ServerRequest, callback: () => Promise<T>): Promise<T> {
  const tenantId = (req as ServerRequest & { tenantId?: string }).tenantId ?? req.user?.tenantId;
  return tenantStorage.run({ tenantId }, callback);
}

describe('createAdminUsageHandlers', () => {
  it('defaults to the latest 30 UTC calendar days and returns the recorded estimate', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest();
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        recordingCoverage: {
          status: 'enabled_for_tenant',
          historicalConfigurationKnown: false,
        },
      }),
    );

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: 'tenant', tenantId: 'tenant-1' },
        from: new Date('2026-09-21T00:00:00.000Z'),
        to: new Date('2026-10-21T00:00:00.000Z'),
        userId: undefined,
        model: undefined,
        groupId: undefined,
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        ...createSnapshot(),
        recordingCoverage: {
          status: 'enabled_for_tenant',
          historicalConfigurationKnown: false,
        },
      }),
    );
  });

  it('marks tenant recording disabled without claiming historical coverage', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest();
    req.config = {
      transactions: { enabled: false },
    } as ServerRequest['config'];
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        recordingCoverage: {
          status: 'disabled_for_tenant',
          historicalConfigurationKnown: false,
        },
      }),
    );
  });

  it('parses inclusive date bounds and user/model filters', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({
      from: '2026-10-01',
      to: '2026-10-07',
      userId: '507f1f77bcf86cd799439011',
      model: 'gpt-6-luna',
    });

    await runWithRequestTenant(req, () => handlers.getUsage(req, createResponse()));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: 'tenant', tenantId: 'tenant-1' },
        from: new Date('2026-10-01T00:00:00.000Z'),
        to: new Date('2026-10-08T00:00:00.000Z'),
        userId: '507f1f77bcf86cd799439011',
        model: 'gpt-6-luna',
        groupId: undefined,
      }),
    );
  });

  it('passes a validated Group filter to the tenant-scoped metrics query', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const res = createResponse();

    const req = createRequest({ groupId: 'project-a' });
    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: 'tenant', tenantId: 'tenant-1' },
        groupId: 'project-a',
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('passes validated cost attribution identifiers and model-call filters through', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({
      usageTenantId: 'tenant-1',
      usageTenantUnscoped: 'false',
      usageTenantExplicitNull: 'false',
      usageUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      usageUserUnassigned: 'false',
      capabilityHubRunId: 'job-run-1',
      clientRequestId: 'office-request-1',
      modelCallRunId: 'provider-run-1',
      modelCallSeq: '12',
      provider: 'openai',
      usageType: 'summarization',
      modelCallPage: '2',
      modelCallPageSize: '40',
    });

    await runWithRequestTenant(req, () => handlers.getUsage(req, createResponse()));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: 'tenant', tenantId: 'tenant-1' },
        usageTenantId: 'tenant-1',
        usageTenantUnscoped: false,
        usageTenantExplicitNull: false,
        usageUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        usageUserUnassigned: false,
        capabilityHubRunId: 'job-run-1',
        clientRequestId: 'office-request-1',
        modelCallRunId: 'provider-run-1',
        modelCallSeq: 12,
        provider: 'openai',
        usageType: 'summarization',
        modelCallPage: 2,
        modelCallPageSize: 40,
      }),
    );
  });

  it('rejects a tenant-detail filter that would cross the active tenant boundary', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({ usageTenantId: 'tenant-2' });
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(res.status).toHaveBeenCalledWith(403);
    expect(getUsageMetrics).not.toHaveBeenCalled();
  });

  it('rejects unscoped tenant identity selection from a tenant request', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({ usageTenantUnscoped: 'true' });
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(res.status).toHaveBeenCalledWith(403);
    expect(getUsageMetrics).not.toHaveBeenCalled();
  });

  it('allows explicit-null tenant selection only through system usage scope', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics, false, true);
    const req = {
      query: { usageTenantExplicitNull: 'true' },
      user: {},
    } as unknown as ServerRequest;
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: 'system' },
        usageTenantExplicitNull: true,
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);

    const tenantScopedMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const tenantHandlers = createHandlers(tenantScopedMetrics);
    const tenantReq = createRequest({ usageTenantExplicitNull: 'true' });
    const tenantRes = createResponse();
    await runWithRequestTenant(tenantReq, () => tenantHandlers.getUsage(tenantReq, tenantRes));
    expect(tenantScopedMetrics).not.toHaveBeenCalled();
    expect(tenantRes.status).toHaveBeenCalledWith(403);
  });

  it('requires a job identifier for the optimized model-call detail view', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({
      view: 'model_calls',
      capabilityHubRunId: 'job-run-1',
      modelCallPage: '1',
    });

    await runWithRequestTenant(req, () => handlers.getUsage(req, createResponse()));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'model_calls',
        capabilityHubRunId: 'job-run-1',
        modelCallPage: 1,
      }),
    );

    const missingJob = createRequest({ view: 'model_calls' });
    const missingJobResponse = createResponse();
    await runWithRequestTenant(missingJob, () => handlers.getUsage(missingJob, missingJobResponse));
    expect(missingJobResponse.status).toHaveBeenCalledWith(400);

    const unclassified = createRequest({
      view: 'model_calls',
      unattributedJob: 'true',
    });
    const unclassifiedResponse = createResponse();
    await runWithRequestTenant(unclassified, () =>
      handlers.getUsage(unclassified, unclassifiedResponse),
    );
    expect(getUsageMetrics).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: 'model_calls', unattributedJob: true }),
    );
    expect(unclassifiedResponse.status).toHaveBeenCalledWith(200);

    const invalidFilter = createRequest({ unattributedJob: 'true' });
    const invalidFilterResponse = createResponse();
    await runWithRequestTenant(invalidFilter, () =>
      handlers.getUsage(invalidFilter, invalidFilterResponse),
    );
    expect(invalidFilterResponse.status).toHaveBeenCalledWith(400);
  });

  it.each([['-1'], ['1.5'], ['1e2'], ['9999999999'], [['1']]])(
    'rejects invalid model-call sequence filter %j before querying',
    async (modelCallSeq) => {
      const getUsageMetrics = jest.fn();
      const handlers = createHandlers(getUsageMetrics);
      const req = createRequest({ modelCallSeq });
      const res = createResponse();

      await runWithRequestTenant(req, () => handlers.getUsage(req, res));

      expect(getUsageMetrics).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    },
  );

  it('uses the optimized model-call-job view and its independent page number', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest({
      view: 'model_call_jobs',
      modelCallJobsPage: '3',
    });

    await runWithRequestTenant(req, () => handlers.getUsage(req, createResponse()));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'model_call_jobs',
        modelCallJobsPage: 3,
      }),
    );
  });

  it.each([
    [{ modelCallPage: '201' }],
    [{ modelCallPage: '-1' }],
    [{ modelCallPageSize: '0' }],
    [{ modelCallPageSize: '51' }],
  ])('rejects an invalid model-call page request %j', async (query) => {
    const getUsageMetrics = jest.fn();
    const handlers = createHandlers(getUsageMetrics);
    const req = createRequest(query);
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it.each(['', ' ', 'x'.repeat(257), 'contains\u0000nul', ['project-a']])(
    'rejects an invalid Group filter without querying: %j',
    async (groupId) => {
      const getUsageMetrics = jest.fn();
      const handlers = createHandlers(getUsageMetrics);
      const res = createResponse();
      const req = createRequest({ groupId });

      await runWithRequestTenant(req, () => handlers.getUsage(req, res));

      expect(getUsageMetrics).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    },
  );

  it.each(['2026-02-30', '10/01/2026', ['2026-10-01']])(
    'rejects malformed dates without querying: %s',
    async (from) => {
      const getUsageMetrics = jest.fn();
      const handlers = createHandlers(getUsageMetrics);
      const req = createRequest({ from, to: '2026-10-07' });
      const res = createResponse();

      await runWithRequestTenant(req, () => handlers.getUsage(req, res));

      expect(getUsageMetrics).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'USAGE_QUERY_INVALID' }),
      );
    },
  );

  it('rejects overlong periods and malformed filters before reading data', async () => {
    const getUsageMetrics = jest.fn();
    const handlers = createHandlers(getUsageMetrics);
    const res = createResponse();

    const first = createRequest({ from: '2025-10-01', to: '2026-10-07' });
    const second = createRequest({
      from: '2026-10-01',
      to: '2026-10-07',
      userId: 'not-an-id',
    });
    await runWithRequestTenant(first, () => handlers.getUsage(first, res));
    await runWithRequestTenant(second, () => handlers.getUsage(second, res));

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenNthCalledWith(1, 400);
    expect(res.status).toHaveBeenNthCalledWith(2, 400);
  });

  it('returns a safe error response when the metrics source fails', async () => {
    const getUsageMetrics = jest.fn().mockRejectedValue(new Error('private database detail'));
    const handlers = createHandlers(getUsageMetrics);
    const res = createResponse();

    const req = createRequest();
    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      code: 'USAGE_METRICS_UNAVAILABLE',
      message: 'Usage metrics are temporarily unavailable.',
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private database detail');
  });

  it('allows only the non-strict, tenantless legacy scope and labels it explicitly', async () => {
    const getUsageMetrics = jest.fn();
    const handlers = createHandlers(getUsageMetrics);
    const res = createResponse();
    const req = { query: {}, user: {} } as unknown as ServerRequest;

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { kind: 'legacy_unscoped' } }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each([
    ['strict tenant isolation', undefined, true],
    ['system tenant', '__SYSTEM__', false],
  ])('rejects %s scope', async (_label, tenantId, strictTenantIsolation) => {
    const getUsageMetrics = jest.fn();
    const handlers = createHandlers(getUsageMetrics, strictTenantIsolation);
    const res = createResponse();
    const req =
      tenantId === undefined
        ? ({ query: {}, user: {} } as unknown as ServerRequest)
        : createRequest({}, tenantId);

    await runWithRequestTenant(req, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('rejects a request tenant that does not match the active tenant context', async () => {
    const getUsageMetrics = jest.fn();
    const handlers = createHandlers(getUsageMetrics);
    const res = createResponse();
    const req = createRequest();

    await tenantStorage.run({ tenantId: 'tenant-2' }, () => handlers.getUsage(req, res));

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USAGE_TENANT_SCOPE_MISMATCH' }),
    );
  });

  it('lists project names only for the active request tenant', async () => {
    const listLeafProjects = jest
      .fn()
      .mockResolvedValue([{ groupId: 'group-1', name: 'Hillcrest' }]);
    const handlers = createAdminUsageHandlers({
      getUsageMetrics: jest.fn(),
      listLeafProjects,
      strictTenantIsolation: false,
    });
    const req = createRequest();
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.listProjects(req, res));

    expect(listLeafProjects).toHaveBeenCalledWith('tenant-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      projects: [{ groupId: 'group-1', name: 'Hillcrest' }],
    });
  });

  it('uses only the configured LEAF tenant for system-wide project names', async () => {
    const listLeafProjects = jest.fn().mockResolvedValue([]);
    const handlers = createAdminUsageHandlers({
      getUsageMetrics: jest.fn(),
      listLeafProjects,
      systemProjectTenantId: 'leaf-tenant',
      strictTenantIsolation: true,
      allowSystemUsageScope: true,
    });
    const req = { query: {}, user: {} } as unknown as ServerRequest;
    const res = createResponse();

    await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, () => handlers.listProjects(req, res));

    expect(listLeafProjects).toHaveBeenCalledWith('leaf-tenant');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ projects: [] });
  });

  it('rejects project lookup when request and active tenant scopes differ', async () => {
    const listLeafProjects = jest.fn();
    const handlers = createAdminUsageHandlers({
      getUsageMetrics: jest.fn(),
      listLeafProjects,
      strictTenantIsolation: false,
    });
    const req = createRequest();
    const res = createResponse();

    await tenantStorage.run({ tenantId: 'tenant-2' }, () => handlers.listProjects(req, res));

    expect(listLeafProjects).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USAGE_TENANT_SCOPE_MISMATCH' }),
    );
  });

  it('returns a safe unavailable response when project directory lookup fails', async () => {
    const listLeafProjects = jest.fn().mockRejectedValue(new Error('private directory detail'));
    const handlers = createAdminUsageHandlers({
      getUsageMetrics: jest.fn(),
      listLeafProjects,
      strictTenantIsolation: false,
    });
    const req = createRequest();
    const res = createResponse();

    await runWithRequestTenant(req, () => handlers.listProjects(req, res));

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      code: 'USAGE_PROJECTS_UNAVAILABLE',
      message: 'Usage project filters are temporarily unavailable.',
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private directory detail');
  });
});
