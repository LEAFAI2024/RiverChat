import type { IUser } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createUserPreferencesHandler } from './preferences';

interface MockResponse extends Partial<Response> {
  statusCode: number;
  body?: object;
  status: jest.Mock;
  json: jest.Mock;
}

function createResponse(): MockResponse {
  const response: MockResponse = {
    statusCode: 200,
    status: jest.fn((statusCode: number) => {
      response.statusCode = statusCode;
      return response;
    }),
    json: jest.fn((body: object) => {
      response.body = body;
      return response;
    }),
  };
  return response;
}

function createRequest(body: object, authenticated = true): Request & { user?: Partial<IUser> } {
  return {
    body,
    user: authenticated ? { id: 'user-1' } : undefined,
  } as Request & { user?: Partial<IUser> };
}

describe('createUserPreferencesHandler', () => {
  it.each(['user', 'agent-user', 'conversation'] as const)(
    'persists the %s stateful workspace default',
    async (statefulCodeEnvironment) => {
      const updateStatefulCodeEnvironment = jest.fn().mockResolvedValue({
        personalization: { statefulCodeEnvironment },
      });
      const handler = createUserPreferencesHandler({ updateStatefulCodeEnvironment });
      const response = createResponse();

      await handler(
        createRequest({ statefulCodeEnvironment }) as Parameters<typeof handler>[0],
        response as Response,
      );

      expect(updateStatefulCodeEnvironment).toHaveBeenCalledWith('user-1', statefulCodeEnvironment);
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        updated: true,
        preferences: { statefulCodeEnvironment },
      });
    },
  );

  it('rejects an invalid stateful workspace default', async () => {
    const updateStatefulCodeEnvironment = jest.fn();
    const handler = createUserPreferencesHandler({ updateStatefulCodeEnvironment });
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'agent' }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('rejects a valid scope excluded by deployment policy', async () => {
    const updateStatefulCodeEnvironment = jest.fn();
    const handler = createUserPreferencesHandler({ updateStatefulCodeEnvironment });
    const response = createResponse();
    const request = createRequest({ statefulCodeEnvironment: 'conversation' }) as Parameters<
      typeof handler
    >[0];
    request.config = {
      endpoints: {
        agents: {
          statefulCodeSessions: { allowedEnvironments: ['user', 'agent-user'] },
        },
      },
    } as NonNullable<typeof request.config>;

    await handler(request, response as Response);

    expect(updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(403);
  });

  it('requires an authenticated user', async () => {
    const updateStatefulCodeEnvironment = jest.fn();
    const handler = createUserPreferencesHandler({ updateStatefulCodeEnvironment });
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'user' }, false) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(401);
  });

  it('returns not found when the user no longer exists', async () => {
    const updateStatefulCodeEnvironment = jest.fn().mockResolvedValue(null);
    const handler = createUserPreferencesHandler({ updateStatefulCodeEnvironment });
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'user' }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(response.statusCode).toBe(404);
  });

  it('persists the Matter minimum score for the authenticated user', async () => {
    const updateMatterPreferences = jest.fn().mockResolvedValue({
      personalization: { matterObservationMinimumScore: 4 },
    });
    const handler = createUserPreferencesHandler({
      updateStatefulCodeEnvironment: jest.fn(),
      updateMatterPreferences,
    });
    const response = createResponse();

    await handler(
      createRequest({ matterObservationMinimumScore: 4 }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateMatterPreferences).toHaveBeenCalledWith('user-1', {
      matterObservationMinimumScore: 4,
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      updated: true,
      preferences: { matterObservationMinimumScore: 4 },
    });
  });

  it.each([0, 6, 2.5, '3'])('rejects invalid Matter minimum score %p', async (score) => {
    const updateMatterPreferences = jest.fn();
    const handler = createUserPreferencesHandler({
      updateStatefulCodeEnvironment: jest.fn(),
      updateMatterPreferences,
    });
    const response = createResponse();

    await handler(
      createRequest({ matterObservationMinimumScore: score }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateMatterPreferences).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('persists the selected Matter agent', async () => {
    const updateMatterPreferences = jest.fn().mockResolvedValue({
      personalization: { matterDefaultAgentId: 'finance_agent' },
    });
    const handler = createUserPreferencesHandler({
      updateStatefulCodeEnvironment: jest.fn(),
      updateMatterPreferences,
    });
    const response = createResponse();

    await handler(
      createRequest({ matterDefaultAgentId: 'finance_agent' }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateMatterPreferences).toHaveBeenCalledWith('user-1', {
      matterDefaultAgentId: 'finance_agent',
    });
    expect(response.statusCode).toBe(200);
  });
});
