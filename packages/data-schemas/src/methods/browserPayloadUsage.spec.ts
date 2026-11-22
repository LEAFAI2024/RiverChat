import mongoose from 'mongoose';
import type { Collection } from 'mongodb';
import { tenantStorage } from '~/config/tenantContext';
import { createBrowserPayloadUsageMethods } from './browserPayloadUsage';
import type { BrowserPayloadUsageRecord } from './browserPayloadUsage';

const TENANT_ID = 'browser-usage-tenant';
const from = new Date('2026-11-01T00:00:00.000Z');
const to = new Date('2026-11-02T00:00:00.000Z');

function createCollection() {
  const document = {
    _id: 'event-1',
    eventId: 'event-1',
    tenantId: TENANT_ID,
    userId: 'user-1',
    capabilityHubRunId: 'run-1',
    assistantToolCallId: 'tool-call-1',
    browserCallId: 'browser-call-1',
    serverName: 'Leaf_Browser_Session',
    toolName: 'browser_snapshot',
    metadataStatus: 'present',
    variant: 'snapshot',
    rawVisibleTextUtf8Bytes: 120,
    rawDomHtmlUtf8Bytes: 300,
    observationUtf8Bytes: 90,
    toolResultUtf8Bytes: 110,
    candidateCount: 8,
    retainedCount: 3,
    tokenCount: null,
    tokenizer: null,
    tokenCountAccuracy: 'unavailable',
    elapsedMs: 40,
    mcpCallElapsedMs: 75,
    outcome: 'success',
    errorCode: null,
    recordedAt: new Date('2026-11-01T10:00:00.000Z'),
  };
  const cursor = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue([document]),
  };
  const collection = {
    createIndex: jest.fn().mockResolvedValue('browser-usage-index'),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    find: jest.fn().mockReturnValue(cursor),
    countDocuments: jest.fn().mockResolvedValue(1),
    aggregate: jest.fn().mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          metadataPresent: 1,
          metadataMissing: 0,
          metadataInvalid: 0,
          success: 1,
          failure: 0,
          blocked: 0,
          unknown: 0,
          rawVisibleTextSum: 120,
          rawVisibleTextCount: 1,
          rawDomHtmlSum: 300,
          rawDomHtmlCount: 1,
          observationSum: 90,
          observationCount: 1,
          toolResultSum: 110,
          toolResultCount: 1,
          candidateSum: 8,
          candidateCount: 1,
          retainedSum: 3,
          retainedCount: 1,
          tokenSum: 0,
          tokenCountCount: 0,
          elapsedSum: 40,
          elapsedCount: 1,
          mcpCallElapsedSum: 75,
          mcpCallElapsedCount: 1,
        },
      ]),
    }),
  };
  return { collection, cursor, document };
}

describe('Browser payload usage methods', () => {
  it('persists numeric measurements and returns tenant-scoped totals and rows', async () => {
    const { collection, document } = createCollection();
    const database = { collection: jest.fn().mockReturnValue(collection) };
    const mongooseWithDatabase = {
      connection: { db: database },
    } as unknown as typeof mongoose;
    const methods = createBrowserPayloadUsageMethods(mongooseWithDatabase);
    const record: BrowserPayloadUsageRecord = {
      eventId: 'event-1',
      tenantId: TENANT_ID,
      userId: 'user-1',
      capabilityHubRunId: 'run-1',
      assistantToolCallId: 'tool-call-1',
      serverName: 'Leaf_Browser_Session',
      toolName: 'browser_snapshot',
      metadataStatus: 'present',
      rawVisibleTextUtf8Bytes: 120,
      rawDomHtmlUtf8Bytes: 300,
      observationUtf8Bytes: 90,
      toolResultUtf8Bytes: 110,
      candidateCount: 8,
      retainedCount: 3,
      tokenCountAccuracy: 'unavailable',
      elapsedMs: 40,
      mcpCallElapsedMs: 75,
      outcome: 'success',
      recordedAt: new Date('2026-11-01T10:00:00.000Z'),
    };

    await tenantStorage.run({ tenantId: TENANT_ID }, async () => {
      await methods.recordBrowserPayloadUsage(record);
      const snapshot = await methods.listBrowserPayloadUsage({
        scope: { kind: 'tenant', tenantId: TENANT_ID },
        from,
        to,
        page: 0,
        pageSize: 25,
      });

      expect(snapshot.totals.observationUtf8Bytes).toEqual({ sum: 90, measuredEvents: 1 });
      expect(snapshot.totals.mcpCallElapsedMs).toEqual({ sum: 75, measuredEvents: 1 });
      expect(snapshot.events[0]).toMatchObject({
        eventId: 'event-1',
        capabilityHubRunId: 'run-1',
        rawDomHtmlUtf8Bytes: 300,
        mcpCallElapsedMs: 75,
      });
    });

    expect(collection.createIndex).toHaveBeenCalledTimes(1);
    expect(collection.updateOne).toHaveBeenCalledWith(
      { _id: 'event-1' },
      { $setOnInsert: expect.objectContaining({ mcpCallElapsedMs: 75 }) },
      { upsert: true },
    );
    expect(collection.find).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_ID, recordedAt: { $gte: from, $lt: to } }),
    );
    expect(document.tenantId).toBe(TENANT_ID);
  });

  it('rejects a query whose tenant differs from the request context', async () => {
    const { collection } = createCollection();
    const mongooseWithDatabase = {
      connection: { db: { collection: jest.fn().mockReturnValue(collection) } },
    } as unknown as typeof mongoose;
    const methods = createBrowserPayloadUsageMethods(mongooseWithDatabase);

    await tenantStorage.run({ tenantId: TENANT_ID }, async () => {
      await expect(
        methods.listBrowserPayloadUsage({
          scope: { kind: 'tenant', tenantId: 'another-tenant' },
          from,
          to,
          page: 0,
          pageSize: 25,
        }),
      ).rejects.toThrow('BROWSER_PAYLOAD_USAGE_TENANT_SCOPE_MISMATCH');
    });
    expect(collection.find).not.toHaveBeenCalled();
  });

  it('rejects a counter outside the accepted range', async () => {
    const { collection } = createCollection();
    const mongooseWithDatabase = {
      connection: { db: { collection: jest.fn().mockReturnValue(collection) } },
    } as unknown as typeof mongoose;
    const methods = createBrowserPayloadUsageMethods(mongooseWithDatabase);

    await tenantStorage.run({ tenantId: TENANT_ID }, async () => {
      await expect(
        methods.recordBrowserPayloadUsage({
          eventId: 'event-invalid',
          tenantId: TENANT_ID,
          userId: 'user-1',
          serverName: 'Leaf_Browser_Session',
          toolName: 'browser_snapshot',
          metadataStatus: 'present',
          observationUtf8Bytes: 1_000_000_001,
          outcome: 'success',
          recordedAt: new Date('2026-11-01T10:00:00.000Z'),
        }),
      ).rejects.toThrow('BROWSER_PAYLOAD_USAGE_RECORD_INVALID');
    });
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});
