import type { NextFunction, Request, Response, RequestHandler } from 'express';

type AgentTriggerRequest = Request & { _isAgentTrigger?: boolean };

type ParsedUserAgent = {
  browser?: { name?: string };
};

type UserAgentMiddlewareDependencies = {
  parseUserAgent: (value: string | undefined) => ParsedUserAgent;
  logViolation: (
    req: Request,
    res: Response,
    type: string,
    details: { type: string },
    score: number | string,
  ) => Promise<void>;
  violationType: string;
  getViolationScore: () => number | string;
  handleError: (res: Response, error: { message: string }) => void;
};

/** Reject non-browser traffic except signed Agent triggers verified by the agent router. */
export function createUserAgentMiddleware({
  parseUserAgent,
  logViolation,
  violationType,
  getViolationScore,
  handleError,
}: UserAgentMiddlewareDependencies): RequestHandler {
  return async (req, res, next: NextFunction) => {
    const agentRequest = req as AgentTriggerRequest;
    const userAgent = parseUserAgent(req.headers['user-agent']);

    if (agentRequest._isAgentTrigger === true || userAgent.browser?.name) {
      return next();
    }

    await logViolation(req, res, violationType, { type: violationType }, getViolationScore());
    return handleError(res, { message: 'Illegal request' });
  };
}
