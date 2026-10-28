import express from 'express';
import request from 'supertest';
import { createRcAdminReadRouter } from './readRouter';

describe('RC metadata router', () => {
  const context = { tenantId: 'tenant-a', actorUserId: 'admin-a' };
  const row = {
    id: 'RC-003',
    tenantId: 'tenant-a',
    projectId: 'site-a',
    projectName: 'Site A',
    holderId: null,
    holderName: null,
    version: 1,
  };
  const setup = () => {
    const resolveTrustedContext = jest.fn().mockResolvedValue(context);
    const authorizeRead = jest.fn().mockResolvedValue(true);
    const listForManagement = jest.fn().mockResolvedValue([row]);
    const app = express();
    app.use(
      '/api/admin/rc-accounts',
      createRcAdminReadRouter({
        resolveTrustedContext,
        authorizeRead,
        listForManagement,
      }),
    );
    return { app, resolveTrustedContext, authorizeRead, listForManagement };
  };

  it('uses the authenticated tenant and returns metadata only', async () => {
    const { app, listForManagement } = setup();
    const result = await request(app).get('/api/admin/rc-accounts?tenantId=tenant-b');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, tenantId: 'tenant-a', value: [row] });
    expect(listForManagement).toHaveBeenCalledWith('tenant-a');
    expect(result.headers['cache-control']).toBe('no-store');
  });

  it('returns the trusted tenant even when no accounts exist', async () => {
    const f = setup();
    f.listForManagement.mockResolvedValueOnce([]);
    const result = await request(f.app).get('/api/admin/rc-accounts?tenantId=tenant-b');
    expect(result.body).toEqual({ ok: true, tenantId: 'tenant-a', value: [] });
  });

  it('preserves an empty project name returned by the source', async () => {
    const f = setup();
    f.listForManagement.mockResolvedValueOnce([{ ...row, projectName: '' }]);
    const result = await request(f.app).get('/api/admin/rc-accounts');
    expect(result.status).toBe(200);
    expect(result.body.value[0].projectName).toBe('');
  });

  it('does not read the database without a session or explicit permission', async () => {
    const f = setup();
    f.resolveTrustedContext.mockResolvedValueOnce(null);
    expect((await request(f.app).get('/api/admin/rc-accounts')).status).toBe(401);
    f.authorizeRead.mockResolvedValueOnce(false);
    expect((await request(f.app).get('/api/admin/rc-accounts')).status).toBe(403);
    expect(f.listForManagement).not.toHaveBeenCalled();
  });

  it('refuses a cross-tenant store result', async () => {
    const f = setup();
    f.listForManagement.mockResolvedValueOnce([{ ...row, tenantId: 'tenant-b' }]);
    const result = await request(f.app).get('/api/admin/rc-accounts');
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ ok: false, error: 'RC_READ_FAILED' });
  });

  it('reports a missing table as unavailable rather than an empty list', async () => {
    const f = setup();
    f.listForManagement.mockRejectedValueOnce(
      Object.assign(new Error('private SQL'), { code: '42P01' }),
    );
    const result = await request(f.app).get('/api/admin/rc-accounts');
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ ok: false, error: 'RC_STORAGE_UNAVAILABLE' });
  });

  it('does not return database diagnostics to the caller', async () => {
    const f = setup();
    f.listForManagement.mockRejectedValueOnce(new Error('private database details'));
    const result = await request(f.app).get('/api/admin/rc-accounts');
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ ok: false, error: 'RC_READ_FAILED' });
  });

  it('does not expose a write operation', async () => {
    const f = setup();
    expect((await request(f.app).post('/api/admin/rc-accounts')).status).toBe(404);
    expect(f.listForManagement).not.toHaveBeenCalled();
  });
});
