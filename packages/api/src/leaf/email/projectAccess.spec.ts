import express from 'express';
import request from 'supertest';
import { createPrivateEmailProjectGrant } from './projectAccess';
import { createPrivateEmailAiProjectCheck } from './aiProject';
import { LeafFeatureError } from '../features/permissions';

const context = {
  tenantId: 'tenant-a',
  riverUserId: 'a'.repeat(24),
  leafUserId: '42',
  sessionId: 'a'.repeat(64),
};

const pilotConfig = JSON.stringify({
  riverUserId: context.riverUserId,
  leafUserId: context.leafUserId,
  groupId: '764',
  emailAddress: 'staff@example.test',
});

function fixture(config: string | null = pilotConfig, recheck = false) {
  const resolveContext = jest.fn().mockResolvedValue(context);
  const getSavedRoom = jest.fn().mockResolvedValue({
    type: 'single',
    groupIds: ['764'],
    state: 'READY',
  });
  const verifyUserGroupAccess = jest.fn().mockResolvedValue(true);
  const app = express();
  const grant = createPrivateEmailProjectGrant({
    pilotConfig: config ?? undefined,
    tenantId: context.tenantId,
    requireAuth: (req, res, next) => {
      const id = req.get('x-fixture-user');
      if (!id) {
        res.sendStatus(401);
        return;
      }
      Object.assign(req, {
        user: {
          _id: req.get('x-fixture-native-user') ?? context.riverUserId,
          provider: 'leaf',
          idOnTheSource: id,
          role: 'USER',
        },
      });
      next();
    },
    resolveContext,
    foundation: { getSavedRoom, verifyUserGroupAccess },
  });
  const standardGate: import('express').RequestHandler = (req, res, next) => {
    if (!req.get('x-fixture-user')) {
      res.sendStatus(401);
      return;
    }
    if (req.get('x-fixture-email-access') !== 'granted') {
      res.sendStatus(403);
      return;
    }
    next();
  };
  app.use(grant?.gate(standardGate) ?? standardGate);
  app.use(async (req, res, next) => {
    try {
      if (recheck) await grant?.authorizeRequest(req);
      res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  app.use(
    (
      error: unknown,
      _req: import('express').Request,
      res: import('express').Response,
      next: import('express').NextFunction,
    ) => {
      if (!(error instanceof LeafFeatureError)) return next(error);
      res.sendStatus(error.status);
    },
  );
  return { app, grant, resolveContext, getSavedRoom, verifyUserGroupAccess };
}

it('uses the verified PMS identity and saved Project for the private mailbox route', async () => {
  const { app, getSavedRoom, verifyUserGroupAccess } = fixture();
  await request(app)
    .get('/email/private/mailboxes?groupId=999')
    .set('x-fixture-user', '42')
    .expect(204);
  expect(getSavedRoom).toHaveBeenCalledWith(context);
  expect(verifyUserGroupAccess).toHaveBeenCalledWith(
    { tenantId: 'tenant-a', userId: context.riverUserId, leafUserId: '42' },
    '764',
  );
});

it('denies a revoked Project and missing selection before any mailbox handler', async () => {
  const { app, getSavedRoom, verifyUserGroupAccess } = fixture();
  verifyUserGroupAccess.mockResolvedValueOnce(false);
  await request(app)
    .post('/email/private/read')
    .set('x-fixture-user', '42')
    .set('x-fixture-email-access', 'granted')
    .expect(403);
  getSavedRoom.mockResolvedValueOnce(null);
  await request(app)
    .get('/email/private/status')
    .set('x-fixture-user', '42')
    .set('x-fixture-email-access', 'granted')
    .expect(403);
  expect(verifyUserGroupAccess).toHaveBeenCalledTimes(1);
});

it('rechecks the pilot selection and PMS grant after an authorized request', async () => {
  const { app, getSavedRoom, verifyUserGroupAccess } = fixture(pilotConfig, true);
  verifyUserGroupAccess.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await request(app).post('/email/private/read').set('x-fixture-user', '42').expect(403);
  expect(getSavedRoom).toHaveBeenCalledTimes(2);
  expect(verifyUserGroupAccess).toHaveBeenCalledTimes(2);
});

it('retains the normal gate for other accounts, company Email and writes', async () => {
  const { app, resolveContext } = fixture();
  await request(app).get('/email/private/mailboxes').expect(401);
  await request(app).get('/email/private/mailboxes').set('x-fixture-user', '43').expect(403);
  await request(app).get('/email/company/mailboxes').set('x-fixture-user', '42').expect(403);
  await request(app).delete('/email/private/mailboxes').set('x-fixture-user', '42').expect(403);
  expect(resolveContext).not.toHaveBeenCalled();
});

it('does not allow a different native user or tenant with the same PMS identity', async () => {
  const { app, resolveContext, getSavedRoom, verifyUserGroupAccess } = fixture();
  await request(app)
    .get('/email/private/mailboxes')
    .set('x-fixture-user', '42')
    .set('x-fixture-native-user', 'b'.repeat(24))
    .set('x-fixture-email-access', 'granted')
    .expect(204);
  expect(resolveContext).not.toHaveBeenCalled();
  resolveContext.mockResolvedValueOnce({ ...context, tenantId: 'tenant-b' });
  await request(app)
    .get('/email/private/mailboxes')
    .set('x-fixture-user', '42')
    .set('x-fixture-email-access', 'granted')
    .expect(401);
  expect(getSavedRoom).not.toHaveBeenCalled();
  expect(verifyUserGroupAccess).not.toHaveBeenCalled();
});

it('checks the selected Project before allowing the scoped Roundcube ticket route', async () => {
  const { app, getSavedRoom, verifyUserGroupAccess } = fixture();
  getSavedRoom.mockResolvedValueOnce({ type: 'single', state: 'READY', groupIds: ['999'] });
  await request(app).get('/email/private/status').set('x-fixture-user', '42').expect(403);
  await request(app).post('/email/private/session-tickets').set('x-fixture-user', '42').expect(204);
  expect(verifyUserGroupAccess).toHaveBeenCalledTimes(1);
  expect(getSavedRoom).toHaveBeenCalledTimes(2);
});

it('limits the mailbox address to the configured tenant and native user', () => {
  const { grant } = fixture();
  expect(
    grant?.mailboxAddressForOwner({ tenantId: context.tenantId, userId: context.riverUserId }),
  ).toBe('staff@example.test');
  expect(
    grant?.mailboxAddressForOwner({ tenantId: 'tenant-b', userId: context.riverUserId }),
  ).toBeUndefined();
});

it('rejects an AI conversation in a different Group even when the selected Project is granted', async () => {
  const { grant, getSavedRoom, verifyUserGroupAccess } = fixture();
  if (!grant) throw new Error('Pilot grant missing');
  await expect(grant.authorizeProject(context, '765')).rejects.toMatchObject({
    code: 'LEAF_FEATURE_DENIED',
  });
  expect(getSavedRoom).not.toHaveBeenCalled();
  expect(verifyUserGroupAccess).not.toHaveBeenCalled();
  await expect(grant.authorizeProject(context, '764')).resolves.toBeUndefined();
});

it('combines the pilot grant with the actual conversation Group', async () => {
  const { grant } = fixture();
  if (!grant) throw new Error('Pilot grant missing');
  let conversationGroup = '765';
  const check = createPrivateEmailAiProjectCheck({
    bridge: { context: async () => context },
    conversations: {
      get: async () => ({
        type: 'single',
        groupIds: [conversationGroup],
        state: 'READY',
        updatedAt: new Date().toISOString(),
      }),
    },
    foundation: { verifyUserGroupAccess: async () => true },
    isOwnerPrivateConversation: async () => true,
    isEmailGroupAllowed: async (verified, groupId) => {
      await grant.authorizeProject(verified, groupId);
      return true;
    },
  });
  const actor = {
    tenantId: context.tenantId,
    userId: context.riverUserId,
    sessionId: context.sessionId,
    surface: 'ai' as const,
    projectId: 'chat-project',
    conversationId: 'conversation',
  };
  await expect(check(actor)).resolves.toBe(false);
  conversationGroup = '764';
  await expect(check(actor)).resolves.toBe(true);
});

it('uses normal authorization without pilot configuration', async () => {
  const { app, resolveContext } = fixture(null);
  await request(app).get('/email/private/mailboxes').set('x-fixture-user', '42').expect(403);
  expect(resolveContext).not.toHaveBeenCalled();
  expect(() => fixture(JSON.stringify({ leafUserId: '42' }))).toThrow(
    'EMAIL_PROJECT_PILOT_CONFIG_INVALID',
  );
});

it('includes source detail in the same Project grant and still rejects a different principal or Project', async () => {
  const { app, verifyUserGroupAccess } = fixture();
  expect(
    (
      await request(app)
        .post('/email/private/source-detail')
        .set('x-fixture-user', context.leafUserId)
    ).status,
  ).toBe(204);
  expect(
    (await request(app).post('/email/private/source-detail').set('x-fixture-user', '999')).status,
  ).toBe(403);
  verifyUserGroupAccess.mockResolvedValue(false);
  expect(
    (
      await request(app)
        .post('/email/private/source-detail')
        .set('x-fixture-user', context.leafUserId)
    ).status,
  ).toBe(403);
});

it.each([
  '/email/private/drafts/preview',
  '/email/private/drafts/manual/receipts',
  '/email/private/drafts/manual/review',
  '/email/private/drafts/manual/send',
])('limits the private draft route %s to the configured user and Project', async (path) => {
  const { app, verifyUserGroupAccess } = fixture();
  await request(app).post(path).set('x-fixture-user', '42').expect(204);
  expect(verifyUserGroupAccess).toHaveBeenCalledTimes(1);
  await request(app).post(path).set('x-fixture-user', '43').expect(403);
  verifyUserGroupAccess.mockResolvedValueOnce(false);
  await request(app).post(path).set('x-fixture-user', '42').expect(403);
});

it.each(['get', 'patch'] as const)(
  'limits %s review mode to the pilot owner and active Project',
  async (method) => {
    const { app, verifyUserGroupAccess } = fixture();
    const path = `/email/private/mailboxes/${'a'.repeat(24)}/review-mode`;
    await request(app)[method](path).set('x-fixture-user', '42').expect(204);
    await request(app)[method](path).set('x-fixture-user', '43').expect(403);
    verifyUserGroupAccess.mockResolvedValueOnce(false);
    await request(app)[method](path).set('x-fixture-user', '42').expect(403);
    expect(verifyUserGroupAccess).toHaveBeenCalledTimes(2);
  },
);
