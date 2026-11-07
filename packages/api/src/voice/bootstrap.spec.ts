import express from 'express';
import request from 'supertest';
import type { Request, Response } from 'express';
import type { TSpecsConfig } from 'librechat-data-provider';
import { createVoiceBootstrapHandler } from './bootstrap';

const policy: TSpecsConfig = {
  enforce: true,
  prioritize: true,
  list: [
    {
      name: 'leaf-assistant',
      label: 'LEAF Assistant',
      preset: { endpoint: 'openAI', model: 'gpt-4o' },
    },
  ],
};

function setup(modelSpecs: TSpecsConfig | null = policy, master = false) {
  const resolveAuthorizedAgentModel = jest.fn(async () => 'gpt-4o');
  const canUseOpenAIModel = jest.fn(async () => true);
  const captureConversation = jest.fn(async (_req: Request, _res: Response) => true);
  const saveConversation = jest.fn(async (_req: Request, convo: Record<string, unknown>) => convo);
  const rollbackConversation = jest.fn(async () => {});
  const reportFailure = jest.fn();
  const app = express();
  app.use(express.json());
  app.post(
    '/bootstrap',
    createVoiceBootstrapHandler({
      master,
      isLeafUser: () => true,
      getModelSpecs: () => modelSpecs ?? undefined,
      resolveAuthorizedAgentModel,
      canUseOpenAIModel,
      captureConversation,
      saveConversation,
      rollbackConversation,
      reportFailure,
    }),
  );
  return {
    app,
    resolveAuthorizedAgentModel,
    canUseOpenAIModel,
    captureConversation,
    saveConversation,
    rollbackConversation,
    reportFailure,
  };
}

const body = {
  endpoint: 'agents',
  agent_id: 'agent-1',
  model: 'gpt-4o',
  leafRoom: { type: 'single', groupIds: ['764'] },
};
const openAI = { endpoint: 'openAI', model: 'gpt-4o', leafRoom: body.leafRoom };

it('creates an OpenAI chat without inventing an Agent', async () => {
  const fixture = setup();
  const result = await request(fixture.app).post('/bootstrap').send(openAI);
  expect(result.status).toBe(201);
  expect(result.body.endpoint).toBe('openAI');
  expect(result.body.agent_id).toBeUndefined();
  expect(result.body.spec).toBe('leaf-assistant');
  expect(fixture.canUseOpenAIModel).toHaveBeenCalledWith(expect.anything(), 'gpt-4o');
  expect(fixture.resolveAuthorizedAgentModel).not.toHaveBeenCalled();
});

it('rejects an invalid Group before agent or storage reads', async () => {
  const fixture = setup();
  const result = await request(fixture.app)
    .post('/bootstrap')
    .send({ ...body, leafRoom: { type: 'single', groupIds: [764] } });
  expect(result.status).toBe(400);
  expect(fixture.resolveAuthorizedAgentModel).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('rejects an arbitrary model even for an accessible Agent', async () => {
  const fixture = setup();
  const result = await request(fixture.app)
    .post('/bootstrap')
    .send({ ...body, model: 'other' });
  expect(result.status).toBe(403);
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('rejects an Agent endpoint outside the enforced direct-model specification', async () => {
  const fixture = setup();
  const result = await request(fixture.app).post('/bootstrap').send(body);
  expect(result.status).toBe(403);
  expect(result.body).toMatchObject({
    success: false,
    error_code: 'LEAF_MODEL_SELECTION_DENIED',
    write_allowed: false,
  });
  expect(fixture.resolveAuthorizedAgentModel).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('fails closed when the server has no enforced model specification', async () => {
  const fixture = setup(null);
  const result = await request(fixture.app).post('/bootstrap').send(openAI);
  expect(result.status).toBe(403);
  expect(result.body.error_code).toBe('LEAF_MODEL_POLICY_REQUIRED');
  expect(fixture.canUseOpenAIModel).not.toHaveBeenCalled();
  expect(fixture.captureConversation).not.toHaveBeenCalled();
});

it('persists a real conversation after immutable Group capture', async () => {
  const fixture = setup();
  const result = await request(fixture.app).post('/bootstrap').send(openAI);
  expect(result.status).toBe(201);
  expect(result.body).toMatchObject({
    spec: 'leaf-assistant',
    model: 'gpt-4o',
    endpoint: 'openAI',
  });
  expect(result.body.conversationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(fixture.captureConversation).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    result.body.conversationId,
    true,
    2,
  );
  expect(fixture.saveConversation).toHaveBeenCalledTimes(1);
});

it('does not save when Group capture denies the request', async () => {
  const fixture = setup();
  fixture.captureConversation.mockImplementation(async (_req, res) => {
    res.status(403).end();
    return false;
  });
  const result = await request(fixture.app).post('/bootstrap').send(openAI);
  expect(result.status).toBe(403);
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});

it('compensates the immutable binding if native storage fails', async () => {
  const fixture = setup();
  fixture.saveConversation.mockRejectedValue(new Error('Mongo unavailable'));
  const result = await request(fixture.app).post('/bootstrap').send(openAI);
  expect(result.status).toBe(503);
  expect(fixture.rollbackConversation).toHaveBeenCalledWith(
    expect.anything(),
    fixture.saveConversation.mock.calls[0][1].conversationId,
  );
});

it('creates a saved Master conversation for an authorized multi-Group scope', async () => {
  const fixture = setup(policy, true);
  const result = await request(fixture.app)
    .post('/bootstrap')
    .send({ ...openAI, leafRoom: { type: 'all-group', groupIds: ['764', '765'] } });
  expect(result.status).toBe(201);
  expect(fixture.captureConversation).toHaveBeenCalled();
  expect(fixture.saveConversation).toHaveBeenCalled();
});

it('rejects a Master model outside the enforced platform spec', async () => {
  const fixture = setup(policy, true);
  const result = await request(fixture.app)
    .post('/bootstrap')
    .send({ ...openAI, model: 'other' });
  expect(result.status).toBe(403);
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});

it('keeps multi-Group bootstrap unavailable to voice', async () => {
  const fixture = setup();
  const result = await request(fixture.app)
    .post('/bootstrap')
    .send({ ...openAI, leafRoom: { type: 'all-group', groupIds: ['764', '765'] } });
  expect(result.status).toBe(400);
  expect(fixture.saveConversation).not.toHaveBeenCalled();
});
