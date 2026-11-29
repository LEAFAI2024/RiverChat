import { hasPermission } from './permissions';
import { AccessRightClient } from './client';
import { accessFixture } from './fixtures';

function response(body: string, request: RequestInit): Response {
  const rpc = JSON.parse(String(request.body)) as { id: string };
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: rpc.id,
      result: { content: [{ type: 'text', text: body }] },
    }),
  );
}

const secureEndpoint = 'https://access.leaf.test/api/mcp';

describe('formal access transport', () => {
  test('confirmed endpoint accepts an unmarked empty denial list without rewriting source', async () => {
    const source = accessFixture();
    source.packages[0].modules = [];
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: async (_url, request) => response(JSON.stringify(source), request!),
    });
    const payload = await client.getUserAccess('1', '1');
    expect(payload).not.toHaveProperty('return_mode');
    expect(payload.packages[0].modules).toEqual([]);
    expect(hasPermission(payload, { moduleCode: 'MODULE__PMS', capability: 'read' })).toBe(true);
  });
  test('exact scalar all survives transport and permits read without granting side effects', async () => {
    const source = accessFixture();
    source.packages[0].modules[0].actions.disabled = 'all';
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: async (_url, request) => response(JSON.stringify(source), request!),
    });
    const payload = await client.getUserAccess('1', '1');
    expect(payload.packages[0].modules[0].actions.disabled).toBe('all');
    expect(hasPermission(payload, { moduleCode: 'MODULE__PMS', capability: 'read' })).toBe(true);
    expect(hasPermission(payload, { moduleCode: 'MODULE__PMS', capability: 'execute' })).toBe(
      false,
    );
  });
  test('retains the explicit deny-list marker through the MCP envelope', async () => {
    const payload = accessFixture();
    payload.return_mode = 'disabled_only';
    payload.packages[0].modules = [];
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: async (_url, request) => response(JSON.stringify(payload), request!),
    });
    expect(await client.getUserAccess('1', '1')).toMatchObject({
      return_mode: 'disabled_only',
      packages: [{ modules: [] }],
    });
  });
  test('sends exact runtime-secret RPC and validates response', async () => {
    const transport = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(
      async (url, options) => {
        expect(String(url)).toBe(secureEndpoint);
        expect(options?.redirect).toBe('error');
        expect(options?.headers).toEqual({
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-runtime-only',
          'x-api-key': 'test-runtime-only',
        });
        expect(JSON.parse(String(options?.body))).toMatchObject({
          method: 'tools/call',
          params: { name: 'get_user_access', arguments: { user_id: '1', group_id: '1' } },
        });
        return response(JSON.stringify(accessFixture()), options!);
      },
    );
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: transport,
    });
    expect((await client.getUserAccess('1', '1')).group_id).toBe('1');
  });
  test('redacts external transport errors', async () => {
    const reportTransportFailure = jest.fn();
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      reportTransportFailure,
      fetchImpl: async () => {
        throw new Error('secret echoed');
      },
    });
    await expect(client.getUserAccess('1', '1')).rejects.toThrow('ACCESS_TRANSPORT_FAILED');
    expect(reportTransportFailure).toHaveBeenCalledWith({
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      kind: 'network',
    });
    expect(JSON.stringify(reportTransportFailure.mock.calls)).not.toMatch(
      /secret|test-runtime-only/,
    );
  });
  test('reports the timeout with the RPC correlation id', async () => {
    const reportTransportFailure = jest.fn();
    let rpcId = '';
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      timeoutMs: 10,
      reportTransportFailure,
      fetchImpl: async (_url, request) => {
        rpcId = JSON.parse(String(request?.body)).id;
        return new Promise((_resolve, reject) => {
          request?.signal?.addEventListener('abort', () => reject(new Error('sensitive data')));
        });
      },
    });
    await expect(client.getUserAccess('user-secret', 'group-secret')).rejects.toThrow(
      'ACCESS_TRANSPORT_FAILED',
    );
    expect(reportTransportFailure).toHaveBeenCalledWith({ requestId: rpcId, kind: 'timeout' });
    expect(JSON.stringify(reportTransportFailure.mock.calls)).not.toMatch(/secret|group|user/);
  });
  test('reports only the HTTP status and correlation id for upstream failure', async () => {
    const reportTransportFailure = jest.fn();
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      reportTransportFailure,
      fetchImpl: async () => new Response('private upstream content', { status: 503 }),
    });
    await expect(client.getUserAccess('1', '1')).rejects.toThrow('ACCESS_TRANSPORT_FAILED');
    expect(reportTransportFailure).toHaveBeenCalledWith({
      requestId: expect.any(String),
      kind: 'http',
      status: 503,
    });
    expect(JSON.stringify(reportTransportFailure.mock.calls)).not.toContain(
      'private upstream content',
    );
  });
  test('service authorization failure is not identity revocation', async () => {
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: async () => new Response('', { status: 403 }),
    });
    await expect(client.getUserAccess('1', '1')).rejects.toThrow('ACCESS_SERVICE_AUTH_FAILED');
  });
  test.each(['{"jsonrpc":"2.0","id":"wrong","result":{"content":[]}}', '{}', 'not json'])(
    'rejects invalid RPC %s',
    async (body) => {
      const client = new AccessRightClient({
        endpoint: secureEndpoint,
        getSecret: () => 'test-runtime-only',
        fetchImpl: async () => new Response(body),
      });
      await expect(client.getUserAccess('1', '1')).rejects.toThrow('INVALID_ACCESS_ENVELOPE');
    },
  );
  test('rejects ambiguous MCP content', async () => {
    const client = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => 'test-runtime-only',
      fetchImpl: async (_url, request) => {
        const rpc = JSON.parse(String(request?.body)) as { id: string };
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                { type: 'text', text: '{}' },
                { type: 'text', text: '{}' },
              ],
            },
          }),
        );
      },
    });
    await expect(client.getUserAccess('1', '1')).rejects.toThrow('INVALID_ACCESS_ENVELOPE');
  });
  test('missing secret never calls transport', async () => {
    const transport = jest.fn();
    const configuredClient = new AccessRightClient({
      endpoint: secureEndpoint,
      getSecret: () => '',
      fetchImpl: transport,
    });
    await expect(configuredClient.getUserAccess('1', '1')).rejects.toThrow(
      'ACCESS_SECRET_UNAVAILABLE',
    );
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    undefined,
    'ftp://access.leaf.test/api/mcp',
    'http://untrusted.example/api/mcp',
    'http://18.140.20.20:8080/api/mcp',
  ])(
    'fails closed without sending credentials for an absent or invalid endpoint: %s',
    async (endpoint) => {
      const transport = jest.fn();
      const getSecret = jest.fn(() => 'must-not-be-read');
      const client = new AccessRightClient({ endpoint, getSecret, fetchImpl: transport });
      await expect(client.getUserAccess('1', '1')).rejects.toThrow('INVALID_ACCESS_ENDPOINT');
      expect(getSecret).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    },
  );

  test('permits the explicitly configured HTTP MCP endpoint for local development', async () => {
    const transport = jest.fn(async (_url, request) =>
      response(JSON.stringify(accessFixture()), request!),
    );
    const client = new AccessRightClient({
      endpoint: 'http://18.140.20.20:80/api/mcp',
      getSecret: () => 'test-runtime-only',
      fetchImpl: transport,
    });
    await expect(client.getUserAccess('1', '1')).resolves.toMatchObject({ group_id: '1' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
