import type { IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createAgentAppearanceHandlers } from './appearance';

jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() } }));

function response() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    setHeader: jest.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  return res as typeof res & Response;
}

test('reads the current user preference with caching disabled', async () => {
  const get = jest
    .fn()
    .mockResolvedValue({ agentAppearance: { agent_1: 'happy' } } as unknown as IUser);
  const handlers = createAgentAppearanceHandlers({
    getUserById: get,
    updateUserAgentAppearance: jest.fn(),
  });
  const res = response();
  await handlers.get(request('user-1'), res);
  expect(get).toHaveBeenCalledWith('user-1', '+agentAppearance');
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(res.body).toEqual({ agent_1: 'happy' });
});
function request(id: string | undefined, agentId = 'agent_1', appearance: unknown = 'happy') {
  return {
    user: id ? { id } : undefined,
    params: { agentId },
    body: { appearance },
  } as unknown as ServerRequest;
}

test('saves only the authenticated user and requested agent', async () => {
  const update = jest.fn().mockResolvedValue({} as IUser);
  const handlers = createAgentAppearanceHandlers({
    getUserById: jest.fn(),
    updateUserAgentAppearance: update,
  });
  const res = response();
  await handlers.put(request('user-1'), res);
  expect(update).toHaveBeenCalledWith('user-1', 'agent_1', 'happy');
  expect(res.statusCode).toBe(200);
});

test('rejects unauthenticated and invalid updates without touching storage', async () => {
  const update = jest.fn();
  const handlers = createAgentAppearanceHandlers({
    getUserById: jest.fn(),
    updateUserAgentAppearance: update,
  });
  for (const req of [
    request(undefined),
    request('u', '$bad'),
    request('u', 'agent_1', 'invented'),
  ]) {
    const res = response();
    await handlers.put(req, res);
    expect([400, 401]).toContain(res.statusCode);
  }
  expect(update).not.toHaveBeenCalled();
});

test('reports storage failure rather than claiming success', async () => {
  const handlers = createAgentAppearanceHandlers({
    getUserById: jest.fn(),
    updateUserAgentAppearance: jest.fn().mockRejectedValue(new Error('secret')),
  });
  const res = response();
  await handlers.put(request('u'), res);
  expect(res.statusCode).toBe(500);
  expect(JSON.stringify(res.body)).not.toContain('secret');
});

test('clears only the authenticated user preferences', async () => {
  const update = jest.fn().mockResolvedValue({} as IUser);
  const handlers = createAgentAppearanceHandlers({
    getUserById: jest.fn(),
    updateUserAgentAppearance: update,
  });
  const res = response();
  await handlers.clear(request('user-1'), res);
  expect(update).toHaveBeenCalledWith('user-1', '__clear_all__', 'clear');
  expect(res.statusCode).toBe(200);
});
