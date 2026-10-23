import express from 'express';
import request from 'supertest';
import { SystemCapabilities, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { Request, Response, NextFunction } from 'express';
import { createWhatsAppCompanyLineAdminAccess } from './adapter';

const tenantId = 'synthetic-configured-company';
const actorId = '111111111111111111111111';
const allCapabilities = Object.values(SystemCapabilities);

function setup(config: { tenantId?: string } = { tenantId }) {
  const state: {
    user: { id: string; role: string; tenantId?: string } | null;
    platform: Set<string>;
    tenant: Set<string>;
    fail: boolean;
    checks: { capability: string; platformOnly: boolean }[];
  } = {
    user: { id: actorId, role: 'ADMIN' },
    platform: new Set(allCapabilities),
    tenant: new Set(allCapabilities),
    fail: false,
    checks: [],
  };
  const access = createWhatsAppCompanyLineAdminAccess({
    tenantId: config.tenantId,
    async hasCapability(_request, capability, options) {
      state.checks.push({ capability, platformOnly: options.platformOnly });
      if (state.fail) throw new Error('SYNTHETIC_CAPABILITY_STORE_FAILED');
      return (options.platformOnly ? state.platform : state.tenant).has(capability);
    },
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.defineProperty(req, 'user', { value: state.user });
    next();
  });
  for (const permission of ['read', 'manage'] as const) {
    app.get(`/${permission}`, async (req, res, next) => {
      try {
        const context = await access.resolveTrustedContext(req);
        if (!context) return void res.sendStatus(401);
        let suppliedContext = context;
        if (req.query.tamper === 'tenant')
          suppliedContext = { ...context, tenantId: 'synthetic-other-company' };
        if (req.query.tamper === 'actor')
          suppliedContext = { ...context, actorUserId: '222222222222222222222222' };
        if (!(await access.authorize(req, suppliedContext, permission)))
          return void res.sendStatus(403);
        res.json(context);
      } catch (error) {
        next(error);
      }
    });
  }
  app.use((_error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error_code: 'SYNTHETIC_BOUNDARY_FAILED' });
  });
  return { app, state };
}

test('explicit platform ADMIN grants target only the configured company without changing principal data', async () => {
  const { app, state } = setup();
  const before = { ...state.user };
  const response = await request(app).get('/read?tenantId=untrusted-query');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ tenantId, actorUserId: actorId });
  expect(state.user).toEqual(before);
  expect(state.checks.every((check) => check.platformOnly)).toBe(true);
});

test('matching tenant administrator uses tenant capabilities', async () => {
  const { app, state } = setup();
  state.user = { id: actorId, role: 'TENANT_ADMIN', tenantId };
  state.platform.clear();
  expect((await request(app).get('/manage')).status).toBe(200);
  expect(state.checks.every((check) => !check.platformOnly)).toBe(true);
});

test.each(['synthetic-other-company', SYSTEM_TENANT_ID, ''])(
  'rejects an explicit foreign or invalid tenant %s even for platform ADMIN',
  async (foreignTenant) => {
    const { app, state } = setup();
    state.user = { id: actorId, role: 'ADMIN', tenantId: foreignTenant };
    expect((await request(app).get('/manage')).status).toBe(401);
    expect(state.checks).toEqual([]);
  },
);

test('tenant absence alone never grants company administration', async () => {
  const { app, state } = setup();
  state.user = { id: actorId, role: 'USER' };
  expect((await request(app).get('/read')).status).toBe(401);
  expect(state.checks).toEqual([]);
});

test('tenant-scoped grants cannot stand in for explicit platform grants', async () => {
  const { app, state } = setup();
  state.platform.clear();
  expect((await request(app).get('/read')).status).toBe(401);
});

test('checks access, read and manage capabilities separately and honors revocation', async () => {
  const { app, state } = setup();
  state.platform.delete(SystemCapabilities.MANAGE_USERS);
  expect((await request(app).get('/read')).status).toBe(200);
  expect((await request(app).get('/manage')).status).toBe(403);
  state.platform.delete(SystemCapabilities.READ_USERS);
  expect((await request(app).get('/read')).status).toBe(403);
  state.platform.delete(SystemCapabilities.ACCESS_ADMIN);
  expect((await request(app).get('/read')).status).toBe(401);
});

test('a revoked global ADMIN role cannot reuse platform capabilities', async () => {
  const { app, state } = setup();
  expect((await request(app).get('/manage')).status).toBe(200);
  state.user = { id: actorId, role: 'USER' };
  expect((await request(app).get('/manage')).status).toBe(401);
});

test.each(['tenant', 'actor'])('rejects a forged %s in a supplied context', async (tamper) => {
  const { app } = setup();
  expect((await request(app).get(`/manage?tamper=${tamper}`)).status).toBe(403);
});

test.each(['', ' ', undefined, SYSTEM_TENANT_ID])(
  'missing or invalid configuration fails closed: %s',
  async (value) => {
    const { app } = setup({ tenantId: value });
    expect((await request(app).get('/read')).status).toBe(401);
  },
);

test('missing principal and capability outages remain failures', async () => {
  const { app, state } = setup();
  state.user = null;
  expect((await request(app).get('/read')).status).toBe(401);
  state.user = { id: actorId, role: 'ADMIN' };
  state.fail = true;
  const response = await request(app).get('/read');
  expect(response.status).toBe(500);
  expect(response.text).not.toContain('CAPABILITY_STORE_FAILED');
});
