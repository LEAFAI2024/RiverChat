/** @jest-environment node */
import axios from 'axios';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import {
  getStartupConfig,
  getConversationById,
  getProjectById,
  getAIEndpoints,
  getModels,
  getRole,
  listAgents,
  listConversations,
} from './data-service';
import { PermissionBits } from './accessPermissions';

describe('bootstrap reads against a stalled HTTP server', () => {
  let server: Server;
  const originalBaseURL = axios.defaults.baseURL;
  const originalProxy = axios.defaults.proxy;
  let respond = false;
  const received = new Set<string>();

  beforeAll(async () => {
    server = createServer((request, response) => {
      received.add(request.url ?? '');
      if (respond) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ fixture: 'recovered' }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address == null || typeof address === 'string') throw new Error('Missing test port');
    axios.defaults.baseURL = `http://127.0.0.1:${address.port}`;
    axios.defaults.proxy = false;
  });

  afterAll(async () => {
    axios.defaults.baseURL = originalBaseURL;
    axios.defaults.proxy = originalProxy;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it('terminates every required read and permits a fresh successful retry', async () => {
    const reads = [
      getStartupConfig,
      getAIEndpoints,
      getModels,
      () => getRole('USER'),
      () => getConversationById('fixture-chat'),
      () => getProjectById('fixture-project'),
      () => listAgents({ requiredPermission: PermissionBits.VIEW }),
      () => listConversations({ limit: 1 }),
    ];
    const results = await Promise.allSettled(reads.map((read) => read()));
    expect(received.size).toBe(8);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') {
        expect(axios.isAxiosError(result.reason)).toBe(true);
        expect(result.reason.code).toBe('ECONNABORTED');
        expect(result.reason.config.timeout).toBe(30_000);
      }
    }
    respond = true;
    await expect(Promise.all(reads.map((read) => read()))).resolves.toEqual(
      reads.map(() => ({ fixture: 'recovered' })),
    );
  }, 45_000);

  it('honors caller cancellation of a history lookup and conversation list before deadline', async () => {
    respond = false;
    const reads = [
      (signal?: AbortSignal) => getConversationById('cancelled-chat', signal),
      (signal?: AbortSignal) => listConversations({ limit: 1 }, signal),
    ];
    for (const read of reads) {
      const controller = new AbortController();
      const arrived = new Promise<void>((resolve) => server.once('request', () => resolve()));
      const result = read(controller.signal).catch((error: Error) => error);
      await arrived;
      controller.abort();
      expect(axios.isCancel(await result)).toBe(true);
    }
  });
});
