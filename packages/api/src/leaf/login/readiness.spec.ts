import express from 'express';
import request from 'supertest';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createLeafInitializationReadiness } from './runtime';
import { createLeafReadinessHandler } from './http';

function pendingInitialization() {
  let complete!: () => void;
  let fail!: (error: Error) => void;
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    complete = resolveReady;
    fail = rejectReady;
  });
  return { ready, complete, fail };
}

function genericReadinessApp(
  serverReady: boolean,
  leaf: { getReadiness: () => 'starting' | 'ready' | 'failed' } | null,
) {
  const source = readFileSync(resolve(__dirname, '../../../../../api/server/index.js'), 'utf8');
  const registration = source.match(
    /app\.get\('\/readyz', \(_req, res\) => \{[\s\S]*?\n[ ]{2}\}\);/,
  );
  if (!registration) throw new Error('Native readiness registration not found');
  const app = express();
  runInNewContext(registration[0], { app, serverReady, leaf });
  return app;
}

describe('LEAF readiness endpoint', () => {
  it.each([
    ['starting', 503, { ready: false }],
    ['failed', 503, { ready: false, error_code: 'LEAF_BOOTSTRAP_FAILED' }],
    ['ready', 200, { ready: true }],
  ] as const)('reports %s state without leaking bootstrap errors', async (state, status, body) => {
    const app = express();
    app.get(
      '/api/auth/leaf/readyz',
      createLeafReadinessHandler(() => state),
    );

    const response = await request(app).get('/api/auth/leaf/readyz');
    expect(response.status).toBe(status);
    expect(response.body).toEqual(body);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text).not.toContain('password');
  });
});

describe('native required initialization readiness', () => {
  it('keeps LEAF readiness separate from core API readiness during initialization', async () => {
    const schema = pendingInitialization();
    const whatsapp = pendingInitialization();
    const startWhatsApp = jest.fn(() => whatsapp.ready);
    const initialization = createLeafInitializationReadiness(schema.ready, startWhatsApp);
    const app = genericReadinessApp(true, initialization);
    app.get('/api/auth/leaf/readyz', createLeafReadinessHandler(initialization.getReadiness));
    expect(initialization.getReadiness()).toBe('starting');
    expect(startWhatsApp).not.toHaveBeenCalled();
    expect((await request(app).get('/readyz')).status).toBe(200);
    schema.complete();
    expect((await request(app).get('/api/auth/leaf/readyz')).status).toBe(503);
    expect(startWhatsApp).toHaveBeenCalledTimes(1);
    expect(initialization.getReadiness()).toBe('starting');
    expect(() => initialization.assertReady()).toThrow('WHATSAPP_STARTUP_UNAVAILABLE');
    expect((await request(app).get('/readyz')).status).toBe(200);
    whatsapp.complete();
    await initialization.ready;
    expect(initialization.assertReady()).toBeUndefined();
    expect(initialization.getReadiness()).toBe('ready');
    expect((await request(app).get('/readyz')).status).toBe(200);
    expect((await request(app).get('/api/auth/leaf/readyz')).body).toEqual({ ready: true });
  });

  it.each(['schema', 'whatsapp'])(
    'retains %s initialization failure without leaking details',
    async (stage) => {
      const schema = pendingInitialization();
      const whatsapp = pendingInitialization();
      const startWhatsApp = jest.fn(() => whatsapp.ready);
      const initialization = createLeafInitializationReadiness(schema.ready, startWhatsApp);
      const failure = new Error('private initialization detail');
      if (stage === 'schema') schema.fail(failure);
      else {
        schema.complete();
        whatsapp.fail(failure);
      }
      await expect(initialization.ready).rejects.toBe(failure);
      expect(initialization.getReadiness()).toBe('failed');
      expect(() => initialization.assertReady()).toThrow('WHATSAPP_STARTUP_UNAVAILABLE');
      expect(startWhatsApp).toHaveBeenCalledTimes(stage === 'schema' ? 0 : 1);
      const app = genericReadinessApp(true, initialization);
      app.get('/api/auth/leaf/readyz', createLeafReadinessHandler(initialization.getReadiness));
      const coreResponse = await request(app).get('/readyz');
      expect(coreResponse.status).toBe(200);
      expect(coreResponse.text).not.toContain(failure.message);

      const leafResponse = await request(app).get('/api/auth/leaf/readyz');
      expect(leafResponse.status).toBe(503);
      expect(leafResponse.text).not.toContain(failure.message);
    },
  );

  it('does not require an external account connection once native initialization finishes', async () => {
    const initialization = createLeafInitializationReadiness(Promise.resolve(), async () => {});
    await initialization.ready;
    expect((await request(genericReadinessApp(true, initialization)).get('/readyz')).status).toBe(
      200,
    );
  });

  it.each([false, true])(
    'preserves upstream readiness when LEAF is disabled (serverReady=%s)',
    async (serverReady) => {
      expect((await request(genericReadinessApp(serverReady, null)).get('/readyz')).status).toBe(
        serverReady ? 200 : 503,
      );
    },
  );

  it('does not consult LEAF readiness when reporting core API readiness', async () => {
    const getReadiness = jest.fn(() => 'failed' as const);
    const app = genericReadinessApp(true, { getReadiness });

    expect((await request(app).get('/readyz')).status).toBe(200);
    expect(getReadiness).not.toHaveBeenCalled();
  });

  it('keeps core API unready while its initialization is pending', async () => {
    const app = genericReadinessApp(false, { getReadiness: () => 'ready' });
    expect((await request(app).get('/readyz')).status).toBe(503);
  });
});
