import { logger } from '@librechat/data-schemas';

import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import {
  createArchiveAllHandler,
  protectLeafMasterFromArchive,
  protectLeafAssistantFromDeletion,
} from './archive';

jest.mock('@librechat/data-schemas', () => ({
  logger: {
    error: jest.fn(),
  },
}));

interface MockResponse {
  statusCode: number;
  body: { archivedCount: number } | string | undefined;
  status: jest.Mock;
  json: jest.Mock;
  send: jest.Mock;
}

function mockRequest(): ServerRequest {
  return {
    user: { id: 'user-123' },
  } as Partial<ServerRequest> as ServerRequest;
}

function mockResponse(): Response & MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined,
    status: jest.fn((statusCode: number) => {
      res.statusCode = statusCode;
      return res;
    }),
    json: jest.fn((body: MockResponse['body']) => {
      res.body = body;
      return res;
    }),
    send: jest.fn((body: MockResponse['body']) => {
      res.body = body;
      return res;
    }),
  };
  return res as Partial<Response> as Response & MockResponse;
}

describe('createArchiveAllHandler', () => {
  it('archives the authenticated user conversations and returns the result', async () => {
    const archiveAllConvos = jest.fn().mockResolvedValue({ archivedCount: 4 });
    const handler = createArchiveAllHandler({ archiveAllConvos });
    const res = mockResponse();

    await handler(mockRequest(), res);

    expect(archiveAllConvos).toHaveBeenCalledWith('user-123');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ archivedCount: 4 });
  });

  it('logs and returns 500 when archiving fails', async () => {
    const error = new Error('Database error');
    const archiveAllConvos = jest.fn().mockRejectedValue(error);
    const handler = createArchiveAllHandler({ archiveAllConvos });
    const res = mockResponse();

    await handler(mockRequest(), res);

    expect(logger.error).toHaveBeenCalledWith('Error archiving all conversations', error);
    expect(res.statusCode).toBe(500);
    expect(res.body).toBe('Error archiving all conversations');
  });
});

describe('protectLeafMasterFromArchive', () => {
  it.each([
    { leafMasterConversation: true, leafSpecialAgentId: null },
    { leafMasterConversation: false, leafSpecialAgentId: 'staff' },
  ])('protects fixed assistant history from deletion: %o', (locals) => {
    const req = { user: { provider: 'leaf' } } as ServerRequest;
    const res = mockResponse();
    res.locals = locals;
    const next = jest.fn();
    protectLeafAssistantFromDeletion(req, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
  it('rejects archiving a server-bound Special Agent', () => {
    const req = {
      user: { provider: 'leaf' },
      body: { arg: { isArchived: true } },
    } as unknown as ServerRequest;
    const res = mockResponse();
    res.locals = { leafMasterConversation: false, leafSpecialAgentId: 'staff' };
    const next = jest.fn();
    protectLeafMasterFromArchive(req, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
  it.each([
    { master: true, archive: true, status: 403 },
    { master: undefined, archive: true, status: 503 },
    { master: false, archive: true, status: 200 },
    { master: true, archive: false, status: 200 },
  ])('protects fixed Masters while allowing normal chats and restoration: %o', (scenario) => {
    const req = {
      user: { id: 'user-123', provider: 'leaf' },
      body: { arg: { isArchived: scenario.archive } },
    } as unknown as ServerRequest;
    const res = mockResponse();
    res.locals = { leafMasterConversation: scenario.master };
    const next = jest.fn();
    protectLeafMasterFromArchive(req, res, next);
    expect(res.statusCode).toBe(scenario.status);
    expect(next).toHaveBeenCalledTimes(scenario.status === 200 ? 1 : 0);
  });
});
