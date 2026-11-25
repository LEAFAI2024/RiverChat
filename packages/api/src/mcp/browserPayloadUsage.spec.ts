import {
  BROWSER_PAYLOAD_USAGE_META_KEY,
  readBrowserPayloadMetrics,
  runBrowserPayloadUsageCall,
} from './browserPayloadUsage';

function validMetadata() {
  return {
    schemaVersion: 1,
    variant: 'snapshot',
    rawVisibleTextUtf8Bytes: 120,
    rawDomHtmlUtf8Bytes: 240,
    observationUtf8Bytes: 90,
    candidateCount: 8,
    retainedCount: 3,
    tokenCount: 41,
    tokenizer: 'browser-tokenizer-v1',
    tokenCountAccuracy: 'exact',
    elapsedMs: 125,
    outcome: 'success',
  };
}

function recordCall(overrides: Partial<Parameters<typeof runBrowserPayloadUsageCall>[0]> = {}) {
  const records: Parameters<
    Parameters<typeof runBrowserPayloadUsageCall>[0]['recordBrowserPayloadUsage']
  >[0][] = [];
  const persistenceErrors: unknown[] = [];
  const input: Parameters<typeof runBrowserPayloadUsageCall>[0] = {
    user: { id: 'user-1', tenantId: 'tenant-1' },
    capabilityHubRunId: 'run-1',
    assistantToolCallId: 'assistant-call-1',
    serverName: 'Leaf_Browser_Session',
    toolName: 'browser_snapshot',
    createCallId: () => 'host-call-1',
    now: jest.fn().mockReturnValueOnce(100).mockReturnValueOnce(135).mockReturnValueOnce(140),
    recordBrowserPayloadUsage: async (record) => {
      records.push(record);
    },
    reportPersistenceError: (error) => persistenceErrors.push(error),
    invoke: async () => 'formatted result',
    ...overrides,
  };
  return { input, records, persistenceErrors };
}

describe('Browser payload MCP call measurement', () => {
  it('forwards the host call id and records validated Browser measurements without page content', async () => {
    const onResultReceived = jest.fn();
    const { input, records } = recordCall({
      onResultReceived,
      invoke: async ({ browserCallId, onResult }) => {
        expect(browserCallId).toBe('host-call-1');
        onResult({
          content: [{ type: 'text', text: 'private page text' }],
          _meta: { [BROWSER_PAYLOAD_USAGE_META_KEY]: validMetadata() },
        });
        return [{ type: 'text', text: 'formatted page text' }];
      },
    });

    const result = await runBrowserPayloadUsageCall(input);

    expect(result).toEqual([{ type: 'text', text: 'formatted page text' }]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      eventId: 'host-call-1',
      browserCallId: null,
      capabilityHubRunId: 'run-1',
      assistantToolCallId: 'assistant-call-1',
      metadataStatus: 'present',
      rawVisibleTextUtf8Bytes: 120,
      rawDomHtmlUtf8Bytes: 240,
      observationUtf8Bytes: 90,
      tokenCount: 41,
      tokenCountAccuracy: 'exact',
      mcpCallElapsedMs: 35,
      outcome: 'success',
    });
    expect(records[0].toolResultUtf8Bytes).toBe(
      Buffer.byteLength(JSON.stringify([{ type: 'text', text: 'formatted page text' }]), 'utf8'),
    );
    expect(records[0]).not.toHaveProperty('content');
    expect(records[0]).not.toHaveProperty('arguments');
    expect(onResultReceived).toHaveBeenCalledTimes(1);
    expect(onResultReceived).toHaveBeenCalledWith(
      expect.objectContaining({ _meta: expect.any(Object) }),
    );
  });

  it('stores missing measurements as null instead of filling in zeroes', async () => {
    const { input, records } = recordCall({
      invoke: async ({ onResult }) => {
        onResult({ content: [{ type: 'text', text: 'page content' }] });
        return 'formatted';
      },
    });

    await runBrowserPayloadUsageCall(input);

    expect(records[0]).toMatchObject({
      metadataStatus: 'missing',
      rawVisibleTextUtf8Bytes: null,
      rawDomHtmlUtf8Bytes: null,
      observationUtf8Bytes: null,
      tokenCount: null,
      tokenCountAccuracy: null,
      outcome: 'success',
    });
  });

  it('accepts Browser v1.1 metrics without trusting or persisting its turn attribution extension', async () => {
    const { input, records } = recordCall({
      invoke: async ({ onResult }) => {
        onResult({
          _meta: {
            [BROWSER_PAYLOAD_USAGE_META_KEY]: {
              ...validMetadata(),
              schemaVersion: '1.1',
              browser_related_turn: {
                status: 'attributed',
                turn_key: 'browser-turn-v1:untrusted-extension',
                attribution_basis: 'verified_capability_generation_scope',
              },
            },
          },
        });
        return 'formatted result';
      },
    });

    await runBrowserPayloadUsageCall(input);

    expect(records[0]).toMatchObject({
      metadataStatus: 'present',
      observationUtf8Bytes: 90,
      tokenCount: 41,
    });
    expect(records[0]).not.toHaveProperty('browser_related_turn');
    expect(records[0]).not.toHaveProperty('turn_key');
  });

  it('rejects unsupported Browser payload schema versions', () => {
    const parsed = readBrowserPayloadMetrics({
      _meta: {
        [BROWSER_PAYLOAD_USAGE_META_KEY]: {
          ...validMetadata(),
          schemaVersion: '2.0',
        },
      },
    });

    expect(parsed).toEqual({ status: 'invalid', metrics: null });
  });

  it('rejects internally inconsistent token metadata', () => {
    const parsed = readBrowserPayloadMetrics({
      _meta: {
        [BROWSER_PAYLOAD_USAGE_META_KEY]: {
          ...validMetadata(),
          tokenCount: null,
        },
      },
    });

    expect(parsed).toEqual({ status: 'invalid', metrics: null });
  });

  it('records MCP errors while preserving the tool error result', async () => {
    const { input, records } = recordCall({
      invoke: async ({ onResult }) => {
        onResult({
          isError: true,
          content: [{ type: 'text', text: 'MCP_TOOL_ERROR' }],
        });
        return ['MCP_TOOL_ERROR'];
      },
    });

    await runBrowserPayloadUsageCall(input);

    expect(records[0]).toMatchObject({
      metadataStatus: 'missing',
      outcome: 'failure',
      errorCode: 'MCP_TOOL_ERROR',
    });
  });

  it('records cancellation and rethrows the original abort error', async () => {
    const abortError = new DOMException('cancelled', 'AbortError');
    const controller = new AbortController();
    controller.abort(abortError);
    const { input, records } = recordCall({
      callSignal: controller.signal,
      invoke: async () => {
        throw abortError;
      },
    });

    await expect(runBrowserPayloadUsageCall(input)).rejects.toBe(abortError);
    expect(records[0]).toMatchObject({
      metadataStatus: 'missing',
      outcome: 'blocked',
      errorCode: 'MCP_CALL_CANCELLED',
      toolResultUtf8Bytes: null,
    });
  });

  it('reports storage failures through the caller without replacing a successful MCP result', async () => {
    const storageError = new Error('storage unavailable');
    const { input, records, persistenceErrors } = recordCall({
      recordBrowserPayloadUsage: async (record) => {
        records.push(record);
        throw storageError;
      },
    });

    await expect(runBrowserPayloadUsageCall(input)).resolves.toBe('formatted result');
    expect(persistenceErrors).toEqual([storageError]);
  });
});
