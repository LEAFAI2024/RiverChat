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
  return { query, user: { tenantId } } as unknown as ServerRequest;
}

function createSnapshot(): UsageMetricsSnapshot {
  return {
    tenantId: 'tenant-1',
    currency: 'USD',
    period: {
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-08T00:00:00.000Z',
      timeZone: 'UTC',
    },
    source: 'recorded_transactions',
    estimated: true,
    estimatedCostUsd: 1,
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
      multiGroupScope: {
        estimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        transactionRows: 0,
        unpricedRows: 0,
      },
      unattributed: {
        estimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        transactionRows: 0,
        unpricedRows: 0,
      },
    },
  };
}

describe('createAdminUsageHandlers', () => {
  const now = () => new Date('2026-10-20T09:00:00.000Z');

  it('defaults to the latest 30 UTC calendar days and returns the recorded estimate', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const req = createRequest();
    const res = createResponse();

    await handlers.getUsage(req, res);

    expect(getUsageMetrics).toHaveBeenCalledWith({
      from: new Date('2026-09-21T00:00:00.000Z'),
      to: new Date('2026-10-21T00:00:00.000Z'),
      userId: undefined,
      model: undefined,
      groupId: undefined,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(createSnapshot());
  });

  it('parses inclusive date bounds and user/model filters', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const req = createRequest({
      from: '2026-10-01',
      to: '2026-10-07',
      userId: '507f1f77bcf86cd799439011',
      model: 'gpt-6-luna',
    });

    await handlers.getUsage(req, createResponse());

    expect(getUsageMetrics).toHaveBeenCalledWith({
      from: new Date('2026-10-01T00:00:00.000Z'),
      to: new Date('2026-10-08T00:00:00.000Z'),
      userId: '507f1f77bcf86cd799439011',
      model: 'gpt-6-luna',
      groupId: undefined,
    });
  });

  it('passes a validated Group filter to the tenant-scoped metrics query', async () => {
    const getUsageMetrics = jest.fn().mockResolvedValue(createSnapshot());
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const res = createResponse();

    await handlers.getUsage(createRequest({ groupId: '764' }), res);

    expect(getUsageMetrics).toHaveBeenCalledWith(expect.objectContaining({ groupId: '764' }));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each(['0', '-1', '7.64', 'abc', ['764']])(
    'rejects an invalid Group filter without querying: %j',
    async (groupId) => {
      const getUsageMetrics = jest.fn();
      const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
      const res = createResponse();

      await handlers.getUsage(createRequest({ groupId }), res);

      expect(getUsageMetrics).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    },
  );

  it.each(['2026-02-30', '10/01/2026', ['2026-10-01']])(
    'rejects malformed dates without querying: %s',
    async (from) => {
      const getUsageMetrics = jest.fn();
      const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
      const req = createRequest({ from, to: '2026-10-07' });
      const res = createResponse();

      await handlers.getUsage(req, res);

      expect(getUsageMetrics).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'USAGE_QUERY_INVALID' }),
      );
    },
  );

  it('rejects overlong periods and malformed filters before reading data', async () => {
    const getUsageMetrics = jest.fn();
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const res = createResponse();

    await handlers.getUsage(createRequest({ from: '2025-10-01', to: '2026-10-07' }), res);
    await handlers.getUsage(
      createRequest({ from: '2026-10-01', to: '2026-10-07', userId: 'not-an-id' }),
      res,
    );

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenNthCalledWith(1, 400);
    expect(res.status).toHaveBeenNthCalledWith(2, 400);
  });

  it('returns a safe error response when the metrics source fails', async () => {
    const getUsageMetrics = jest.fn().mockRejectedValue(new Error('private database detail'));
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const res = createResponse();

    await handlers.getUsage(createRequest(), res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      code: 'USAGE_METRICS_UNAVAILABLE',
      message: 'Usage metrics are temporarily unavailable.',
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private database detail');
  });

  it.each([
    ['missing tenant', undefined],
    ['system tenant', '__SYSTEM__'],
  ])('rejects %s scope', async (_label, tenantId) => {
    const getUsageMetrics = jest.fn();
    const handlers = createAdminUsageHandlers({ getUsageMetrics, now });
    const res = createResponse();
    const req =
      tenantId === undefined
        ? ({ query: {}, user: {} } as unknown as ServerRequest)
        : createRequest({}, tenantId);

    await handlers.getUsage(req, res);

    expect(getUsageMetrics).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USAGE_TENANT_SCOPE_REQUIRED' }),
    );
  });
});
