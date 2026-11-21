import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import type { Express, Request, Response } from 'express';
import type { LeafLoginAuthority } from './authority';
import { FoundationError } from '../foundation/types';

export interface AuthorityDeployment {
  id: string;
  key: string;
  administrative: boolean;
}
const proof = z.string().regex(/^[a-f0-9]{64}$/);
const subject = z
  .string()
  .regex(/^[1-9]\d*$/)
  .max(40);
const auth = z
  .object({
    email: z.string().email().max(254),
    password: z.string().min(1).max(4096),
    requestId: z.string().uuid(),
    previousProof: proof.optional(),
  })
  .strict();
const session = z.object({ proof }).strict();
const migration = z
  .object({
    existingLeafToken: z.string().min(1).max(4096),
    expectedLeafUserId: subject,
    sessionHash: proof,
  })
  .strict();

export function createLeafAuthorityApp(options: {
  authority: LeafLoginAuthority;
  deployments: AuthorityDeployment[];
  ready: Promise<void>;
}): Express {
  if (
    !options.deployments.length ||
    new Set(options.deployments.map((value) => value.id)).size !== options.deployments.length ||
    new Set(options.deployments.map((value) => value.key)).size !== options.deployments.length ||
    options.deployments.some(
      (value) => !value.id.trim() || value.key.length < 32 || /\s/.test(value.key),
    )
  )
    throw new FoundationError('INVALID_AUTHORITY_CONFIGURATION');
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', async (_req, res) => {
    try {
      await options.ready;
      res.json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });
  app.use('/v1', async (req, res, next) => {
    const header = req.get('Authorization');
    if (!header?.startsWith('Bearer ') || header.length > 2048) {
      res.status(401).json({ error_code: 'AUTHORITY_FORBIDDEN' });
      return;
    }
    const actual = createHash('sha256').update(header.slice(7)).digest();
    const deployment = options.deployments.find((value) =>
      timingSafeEqual(createHash('sha256').update(value.key).digest(), actual),
    );
    if (!deployment) {
      res.status(401).json({ error_code: 'AUTHORITY_FORBIDDEN' });
      return;
    }
    try {
      await options.ready;
      res.locals.deployment = deployment;
      next();
    } catch {
      res.status(503).json({ error_code: 'AUTHORITY_UNAVAILABLE' });
    }
  });
  function route<T>(
    path: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    run: (input: T, deployment: AuthorityDeployment) => Promise<unknown>,
    administrative = false,
  ) {
    app.post('/v1/' + path, async (req: Request, res: Response) => {
      try {
        const deployment = res.locals.deployment as AuthorityDeployment;
        if (administrative && !deployment.administrative)
          throw new FoundationError('AUTHORITY_FORBIDDEN');
        const input = schema.safeParse(req.body);
        if (!input.success) throw new FoundationError('INVALID_AUTHORITY_REQUEST');
        res.json(await run(input.data, deployment));
      } catch (error) {
        const code = error instanceof FoundationError ? error.code : 'AUTHORITY_UNAVAILABLE';
        let status = 503;
        if (code === 'AUTHORITY_FORBIDDEN') status = 403;
        if (code === 'INVALID_AUTHORITY_REQUEST') status = 400;
        if (code === 'AUTH_REAUTH_REQUIRED') status = 401;
        if (code === 'DEVICE_LIMIT_REACHED') status = 409;
        if (
          code === 'LEAF_AUTHORIZATION_FAILED' ||
          code === 'LEAF_PROFILE_REFRESH_DENIED' ||
          code === 'LEAF_GROUP_REFRESH_DENIED' ||
          code === 'LOGIN_IDENTITY_MISMATCH'
        )
          status = 403;
        res.status(status).json({ error_code: code });
      }
    });
  }
  route('authenticate', auth, (input, deployment) =>
    options.authority.authenticate(deployment.id, input),
  );
  route('verify', session, (input, deployment) =>
    options.authority.verify(deployment.id, input.proof),
  );
  route('check', session, (input, deployment) =>
    options.authority.check(deployment.id, input.proof),
  );
  route('logout', session, async (input, deployment) => {
    await options.authority.logout(deployment.id, input.proof);
    return { success: true };
  });
  route('policy/get', z.object({}).strict(), () => options.authority.getPolicy(), true);
  route(
    'policy/set',
    z.object({ maxDevices: z.number().int().min(1).max(20) }).strict(),
    (input, deployment) => options.authority.setPolicy(deployment.id, input.maxDevices),
    true,
  );
  route(
    'sessions/list',
    z.object({ leafUserId: subject }).strict(),
    (input) => options.authority.listSessions(input.leafUserId),
    true,
  );
  route(
    'sessions/revoke',
    z.object({ leafUserId: subject, id: z.string().uuid() }).strict(),
    async (input, deployment) => {
      await options.authority.revoke(deployment.id, input.leafUserId, input.id);
      return { success: true };
    },
    true,
  );
  route('migrate', migration, async (input, deployment) => {
    try {
      return await options.authority.migrate(deployment.id, input);
    } catch (error) {
      if (
        error instanceof FoundationError &&
        ['LEAF_PROFILE_REFRESH_DENIED', 'LEAF_GROUP_REFRESH_DENIED'].includes(error.code)
      )
        throw new FoundationError('AUTH_REAUTH_REQUIRED');
      throw error;
    }
  });
  app.use((_req, res) => {
    res.status(404).json({ error_code: 'AUTHORITY_ROUTE_NOT_FOUND' });
  });
  app.use((_error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    res.status(400).json({ error_code: 'INVALID_AUTHORITY_REQUEST' });
  });
  return app;
}
