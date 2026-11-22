import { tenantStorage } from '@librechat/data-schemas';
import type { BrowserPayloadUsageSnapshot } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { createAdminBrowserPayloadUsageHandler } from './browserPayloadUsage';

function createResponse() {
  const response = { status: jest.fn(), json: jest.fn() };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response as unknown as Response & typeof response;
}

function createSnapshot(): BrowserPayloadUsageSnapshot {
  const emptyMetric = { sum: null, measuredEvents: 0 };
  return {
    period: {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-02T00:00:00.000Z',
      timeZone: 'UTC',
    },
    totals: {
      events: 0,
      metadataPresent: 0,
      metadataMissing: 0,
      metadataInvalid: 0,
      success: 0,
      failure: 0,
      blocked: 0,
      unknown: 0,
      rawVisibleTextUtf8Bytes: emptyMetric,
      rawDomHtmlUtf8Bytes: emptyMetric,
      observationUtf8Bytes: emptyMetric,
      toolResultUtf8Bytes: emptyMetric,
      candidateCount: emptyMetric,
      retainedCount: emptyMetric,
      tokenCount: emptyMetric,
      elapsedMs: emptyMetric,
      mcpCallElapsedMs: emptyMetric,
    },
    events: [],
    page: 0,
    pageSize: 25,
    hasMore: false,
  };
}

describe('createAdminBrowserPayloadUsageHandler', () => {
  it('validates bounded filters and queries only the active tenant scope', async () => {
    const snapshot = createSnapshot();
    const listBrowserPayloadUsage = jest.fn().mockResolvedValue(snapshot);
    const handler = createAdminBrowserPayloadUsageHandler({
      listBrowserPayloadUsage,
      strictTenantIsolation: true,
      now: () => new Date('2026-11-22T12:00:00.000Z'),
    });
    const req = {
      query: {
        from: '2026-11-01',
        to: '2026-11-01',
        page: '0',
        pageSize: '25',
        userId: 'user-1',
        outcome: 'success',
      },
      user: { tenantId: 'tenant-1' },
    } as unknown as ServerRequest;
    const res = createResponse();

    await tenantStorage.run({ tenantId: 'tenant-1' }, () => handler(req, res));

    expect(listBrowserPayloadUsage).toHaveBeenCalledWith({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-02T00:00:00.000Z'),
      page: 0,
      pageSize: 25,
      userId: 'user-1',
      outcome: 'success',
      scope: { kind: 'tenant', tenantId: 'tenant-1' },
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(snapshot);
  });

  it('rejects invalid filters before querying storage', async () => {
    const listBrowserPayloadUsage = jest.fn();
    const handler = createAdminBrowserPayloadUsageHandler({
      listBrowserPayloadUsage,
      strictTenantIsolation: true,
      now: () => new Date('2026-11-22T12:00:00.000Z'),
    });
    const req = {
      query: { from: '2026-02-30', to: '2026-03-01', unexpected: '1' },
      user: { tenantId: 'tenant-1' },
    } as unknown as ServerRequest;
    const res = createResponse();

    await tenantStorage.run({ tenantId: 'tenant-1' }, () => handler(req, res));

    expect(listBrowserPayloadUsage).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ code: 'BROWSER_PAYLOAD_USAGE_QUERY_INVALID' });
  });

  it('rejects tenant context mismatch before querying storage', async () => {
    const listBrowserPayloadUsage = jest.fn();
    const handler = createAdminBrowserPayloadUsageHandler({
      listBrowserPayloadUsage,
      strictTenantIsolation: true,
    });
    const req = {
      query: {},
      user: { tenantId: 'tenant-a' },
    } as unknown as ServerRequest;
    const res = createResponse();

    await tenantStorage.run({ tenantId: 'tenant-b' }, () => handler(req, res));

    expect(listBrowserPayloadUsage).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ code: 'BROWSER_PAYLOAD_USAGE_SCOPE_UNAVAILABLE' });
  });
});
