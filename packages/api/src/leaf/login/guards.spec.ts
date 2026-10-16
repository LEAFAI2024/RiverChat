import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rejectUnsupportedLeafGeneration } from './guards';

describe('unsupported LEAF transport fence; principal authentication is an explicit fixture boundary', () => {
  let server: Server;
  let base: string;
  let providerCalls = 0;
  const paths = ['/assistants/v1', '/assistants/v2', '/remote/completions', '/remote/responses'];
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { user: { provider: req.get('X-Test-Principal') } });
      next();
    });
    for (const path of paths) {
      app.post(path, rejectUnsupportedLeafGeneration, (_req, res) => {
        providerCalls += 1;
        res.sendStatus(200);
      });
    }
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  it.each(paths)('denies a real leaf principal before provider execution at %s', async (path) => {
    const before = providerCalls;
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Principal': 'leaf',
        Cookie: 'leaf_bridge=synthetic-cookie',
      },
      body: JSON.stringify({ provider: 'local', role: 'ADMIN' }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error_code: 'LEAF_GENERATION_UNSUPPORTED',
      write_allowed: false,
    });
    expect(providerCalls).toBe(before);
  });
  it('keeps non-leaf behavior independent of a forged request-body provider', async () => {
    const before = providerCalls;
    const response = await fetch(`${base}${paths[0]}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Principal': 'openid' },
      body: JSON.stringify({ provider: 'leaf' }),
    });
    expect(response.status).toBe(200);
    expect(providerCalls).toBe(before + 1);
  });
});
