import express from 'express';
import request from 'supertest';
import { createMasterAdminHandlers } from './masterAdmin';

describe('Master Agent management settings', () => {
  const read = jest.fn();
  const save = jest.fn();
  const canConfigureAgent = jest.fn();
  const canManageSettings = jest.fn();
  const reportFailure = jest.fn();
  const app = express();
  app.use(express.json());
  const handlers = createMasterAdminHandlers({
    read,
    save,
    canConfigureAgent,
    canManageSettings,
    reportFailure,
  });
  app.get('/master', handlers.read);
  app.put('/master', handlers.save);

  beforeEach(() => {
    jest.resetAllMocks();
    canManageSettings.mockReturnValue(true);
  });

  it('does not expose or change Master settings outside the authorized deployment', async () => {
    canManageSettings.mockReturnValue(false);
    expect((await request(app).get('/master')).status).toBe(403);
    expect((await request(app).put('/master').send({ agentId: 'agent_master' })).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(canConfigureAgent).not.toHaveBeenCalled();
  });

  it('reads the configured identity without caching it', async () => {
    read.mockResolvedValueOnce('agent_master');
    const result = await request(app).get('/master');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ agentId: 'agent_master' });
    expect(result.headers['cache-control']).toContain('no-store');
  });

  it('does not save an absent or unauthorized Agent', async () => {
    canConfigureAgent.mockResolvedValueOnce(false);
    expect((await request(app).put('/master').send({ agentId: 'agent_other' })).status).toBe(404);
    expect(save).not.toHaveBeenCalled();
  });

  it('saves a verified Agent', async () => {
    canConfigureAgent.mockResolvedValueOnce(true);
    const result = await request(app).put('/master').send({ agentId: 'agent_master' });
    expect(result.status).toBe(200);
    expect(save).toHaveBeenCalledWith('agent_master');
  });

  it('rejects malformed input and does not expose storage errors', async () => {
    expect((await request(app).put('/master').send({ agentId: '  ' })).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
    read.mockRejectedValueOnce(new Error('private database detail'));
    const result = await request(app).get('/master');
    expect(result.status).toBe(503);
    expect(JSON.stringify(result.body)).not.toContain('private database detail');
  });
});
