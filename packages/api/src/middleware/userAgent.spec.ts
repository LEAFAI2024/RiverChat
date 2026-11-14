import type { NextFunction, Request, Response } from 'express';
import { createUserAgentMiddleware } from './userAgent';

describe('createUserAgentMiddleware', () => {
  const parseUserAgent = jest.fn((value: string | undefined) =>
    value === 'Chrome' ? { browser: { name: 'Chrome' } } : {},
  );
  const logViolation = jest.fn(async () => undefined);
  const handleError = jest.fn();
  const getViolationScore = jest.fn(() => 20);

  const createMiddleware = () =>
    createUserAgentMiddleware({
      parseUserAgent,
      logViolation,
      violationType: 'non_browser',
      getViolationScore,
      handleError,
    });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('allows a verified agent trigger without a browser user agent', async () => {
    const req = {
      headers: { 'user-agent': 'node' },
      _isAgentTrigger: true,
    } as Request & { _isAgentTrigger: boolean };
    const res = {} as Response;
    const next = jest.fn() as NextFunction;

    await createMiddleware()(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(logViolation).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });

  it('continues to reject ordinary non-browser requests', async () => {
    const req = {
      headers: { 'user-agent': 'node' },
      _isAgentTrigger: false,
    } as Request & { _isAgentTrigger: boolean };
    const res = {} as Response;
    const next = jest.fn() as NextFunction;

    await createMiddleware()(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(logViolation).toHaveBeenCalledWith(req, res, 'non_browser', { type: 'non_browser' }, 20);
    expect(handleError).toHaveBeenCalledWith(res, { message: 'Illegal request' });
  });

  it('continues to allow browser requests', async () => {
    const req = {
      headers: { 'user-agent': 'Chrome' },
      _isAgentTrigger: false,
    } as Request & { _isAgentTrigger: boolean };
    const res = {} as Response;
    const next = jest.fn() as NextFunction;

    await createMiddleware()(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(logViolation).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });

  it('rejects a request without a verified agent trigger even when it claims a Social trigger', async () => {
    const req = {
      headers: { 'user-agent': 'node', 'x-lc-agent-trigger': '1' },
      _isAgentTrigger: false,
    } as Request & { _isAgentTrigger: boolean };
    const res = {} as Response;
    const next = jest.fn() as NextFunction;

    await createMiddleware()(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(logViolation).toHaveBeenCalledTimes(1);
    expect(handleError).toHaveBeenCalledTimes(1);
  });
});
