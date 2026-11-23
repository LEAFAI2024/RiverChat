import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { FoundationError } from '../foundation/types';
import { createLeafHistory } from './history';
import { LEAF_SESSION_COOKIE } from './http';

jest.mock('./http', () => ({ LEAF_SESSION_COOKIE: 'leaf_bridge' }));

const compiled: {
  createLeafHistory: typeof createLeafHistory;
  LeafFoundationError: typeof FoundationError;
} | null = process.env.LEAF_TEST_API_ENTRY
  ? createRequire(__filename)(process.env.LEAF_TEST_API_ENTRY)
  : null;
const implementation = compiled
  ? { createLeafHistory: compiled.createLeafHistory, FoundationError: compiled.LeafFoundationError }
  : { createLeafHistory, FoundationError };

describe('native history authorization and late publication', () => {
  const owner = {
    tenantId: 'fixture-tenant',
    riverUserId: 'native-a',
    leafUserId: '51',
    sessionId: 'fixture-session',
  };
  let ids: string[];
  let revoked: boolean;
  let failure: boolean;
  let nativeRead: jest.Mock;
  let context: jest.Mock;
  let readableIds: jest.Mock;
  let fixedConversationIds: jest.Mock;
  let restrictIds: jest.Mock;
  let reportFailure: jest.Mock;
  let nativeUserId: string;
  let app: express.Express;
  let history: ReturnType<typeof createLeafHistory>;

  it('derives fixed identity from server bindings and clears a forged ordinary marker', async () => {
    const result = await request(app).get('/presentation');
    expect(result.status).toBe(200);
    expect(result.body.fixed.leafFixedAssistant).toBe(true);
    expect(result.body.ordinary.leafFixedAssistant).toBe(false);
  });

  it('does not publish ordinary controls when fixed identity storage fails', async () => {
    fixedConversationIds.mockRejectedValue(new Error('Synthetic identity store failure'));
    const result = await request(app).get('/presentation');
    expect(result.status).toBe(503);
    expect(result.body.fixed).toBeUndefined();
    expect(result.body.error_code).toBe('LEAF_HISTORY_FAILED');
  });

  beforeEach(() => {
    ids = ['bound-a'];
    nativeUserId = 'native-a';
    revoked = false;
    failure = false;
    nativeRead = jest.fn(async () => ['synthetic native data']);
    reportFailure = jest.fn();
    context = jest.fn(async () => {
      if (revoked) throw new implementation.FoundationError('SESSION_INVALID');
      return owner;
    });
    readableIds = jest.fn(async () => {
      if (failure) throw new Error('Synthetic database failure');
      return [...ids];
    });
    fixedConversationIds = jest.fn(async () => ['bound-a']);
    restrictIds = jest.fn(async () => ({
      ids: [...ids],
      scopeKey: 'test-rc',
      mode: 'include' as const,
    }));
    history = implementation.createLeafHistory({
      ready: Promise.resolve(),
      bridge: { context },
      conversations: {
        readableIds,
        fixedConversationIds,
      },
      restrictIds,
      getNativeUserId: () => nativeUserId,
      isLeafUser: (req) => req.get('principal') !== 'local',
      reportFailure,
    });
    app = express();
    app.use((req, _res, next) => {
      req.cookies =
        req.get('bridge') === 'missing' ? {} : { [LEAF_SESSION_COOKIE]: 'fixture-session' };
      next();
    });
    app.get('/workspace-visibility', async (req, res, next) => {
      try {
        res.json({ allowed: await history.readableIds?.(req) });
      } catch (error) {
        next(error);
      }
    });
    app.use(history.prepare);
    app.get('/', async (req, res) => {
      const allowed = history.ids(res);
      const result = await nativeRead(allowed);
      if (await history.verify(req, res)) res.json({ result, allowed });
    });
    app.get('/presentation', async (req, res) => {
      const ordinary = history.present(res, {
        conversationId: 'ordinary',
        leafFixedAssistant: true,
      });
      const fixed = history.present(res, { conversationId: 'bound-a' });
      if (await history.verify(req, res)) res.json({ ordinary, fixed });
    });
    app.get('/unscoped-list', async (req, res) => {
      const allowed = await history.listIds(req, res);
      if (allowed === null) return;
      await nativeRead(allowed);
      if (await history.verify(req, res)) res.json({ allowed });
    });
    app.get('/scoped', async (req, res) => {
      const allowed = await history.listIds(req, res, [String(req.query.group)]);
      if (allowed === null) return;
      await nativeRead(allowed);
      if (await history.verify(req, res)) res.json({ allowed });
    });
    app.get('/all-groups', async (req, res) => {
      const allowed = await history.listIds(req, res, ['1', '2']);
      if (allowed === null) return;
      await nativeRead(allowed);
      if (await history.verify(req, res)) res.json({ allowed });
    });
    app.get('/:id', async (req, res) => {
      if (!history.permits(req, res, req.params.id)) return;
      const result = await nativeRead();
      if (await history.verify(req, res)) res.json({ result });
    });
    app.get('/owner/:id', async (req, res) => {
      if (!history.permits(req, res, req.params.id)) return;
      const storageOwnerId = history.storageOwnerId(req, res, req.params.id);
      if (await history.verify(req, res)) res.json({ storageOwnerId });
    });
    app.get('/switch-owner/:id', async (req, res) => {
      if (!history.permits(req, res, req.params.id)) return;
      nativeUserId = 'native-b';
      const storageOwnerId = history.storageOwnerId(req, res, req.params.id);
      await nativeRead(storageOwnerId);
      if (await history.verify(req, res)) res.json({ storageOwnerId });
    });
  });

  it('publishes only after acquiring and rechecking the same authenticated scope', async () => {
    const response = await request(app).get('/');
    expect(response.status).toBe(200);
    expect(response.body.allowed).toEqual(['bound-a']);
    expect(nativeRead).toHaveBeenCalledWith(['bound-a']);
    expect(context).toHaveBeenCalledTimes(2);
  });

  it('intersects the requested Group with authorized history before the list query', async () => {
    ids = ['a', 'b'];
    readableIds.mockImplementation(async (_context, groups) =>
      groups ? ['b', 'outside'] : [...ids],
    );
    const response = await request(app).get('/scoped?group=2');
    expect(response.status).toBe(200);
    expect(response.body.allowed).toEqual(['b']);
    expect(nativeRead).toHaveBeenCalledWith(['b']);
    await request(app).get('/a').expect(200);
  });

  it.each(['/unscoped-list', '/scoped?group=1', '/all-groups'])(
    'excludes every fixed assistant before native pagination at %s but preserves direct access',
    async (route) => {
      ids = ['master-a', 'staff-a', 'operating-a', 'future-special', 'ordinary'];
      fixedConversationIds.mockResolvedValue(ids.slice(0, 4));
      const response = await request(app).get(route);
      expect(response.status).toBe(200);
      expect(response.body.allowed).toEqual(['ordinary']);
      expect(nativeRead).toHaveBeenCalledWith(['ordinary']);
      for (const id of ids)
        await request(app)
          .get('/' + id)
          .expect(200);
    },
  );

  it('fails closed if fixed assistant bindings cannot be read', async () => {
    fixedConversationIds.mockRejectedValue(new Error('database failure'));
    await request(app).get('/all-groups').expect(503);
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('rejects an unavailable Group before accessing native history', async () => {
    readableIds.mockImplementation(async (_context, groups) => {
      if (groups) throw new implementation.FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      return [...ids];
    });
    await request(app).get('/scoped?group=outside').expect(403);
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('intersects an RC restriction with group access before querying native history', async () => {
    ids = ['rc-a-chat', 'rc-b-chat', 'unclassified-personal-chat'];
    restrictIds.mockResolvedValue({
      ids: ['rc-a-chat', 'not-group-authorized'],
      scopeKey: 'rc-a',
      mode: 'include',
    });
    const response = await request(app).get('/');
    expect(response.status).toBe(200);
    expect(response.body.allowed).toEqual(['rc-a-chat']);
    expect(response.body.allowed).not.toContain('unclassified-personal-chat');
    expect(nativeRead).toHaveBeenCalledWith(['rc-a-chat']);
    await request(app).get('/rc-b-chat').expect(403);
  });

  it('does not expose another native owner chat solely because an RC was assigned', async () => {
    restrictIds.mockResolvedValue({
      ids: ['old-owner-chat'],
      scopeKey: 'rc-transfer-with-owner',
      mode: 'include',
      storageBindings: [{ conversationId: 'old-owner-chat', storageOwnerId: 'native-owner-a' }],
    });
    const response = await request(app).get('/owner/old-owner-chat');
    expect(response.status).toBe(403);
  });

  it('retains the current owner chat while excluding a transferred owner even if the group list contains both', async () => {
    ids = ['own-chat', 'old-owner-chat'];
    restrictIds.mockResolvedValue({
      ids: [...ids],
      scopeKey: 'mixed-owner-rc',
      mode: 'include',
      storageBindings: [
        { conversationId: 'own-chat', storageOwnerId: 'native-a' },
        { conversationId: 'old-owner-chat', storageOwnerId: 'native-owner-a' },
      ],
    });
    expect((await request(app).get('/')).body.allowed).toEqual(['own-chat']);
    expect((await request(app).get('/owner/own-chat')).body).toEqual({
      storageOwnerId: 'native-a',
    });
    expect((await request(app).get('/old-owner-chat')).status).toBe(403);
  });

  it('does not publish data if the RC restriction changes during the native read', async () => {
    ids = ['rc-a-chat', 'rc-b-chat'];
    restrictIds.mockResolvedValue({ ids: ['rc-a-chat'], scopeKey: 'rc-a', mode: 'include' });
    nativeRead.mockImplementation(async () => {
      restrictIds.mockResolvedValue({ ids: ['rc-b-chat'], scopeKey: 'rc-b', mode: 'include' });
      return ['stale synthetic data'];
    });
    const response = await request(app).get('/');
    expect(response.status).toBe(403);
    expect(response.body).not.toHaveProperty('result');
    expect(response.body.error_code).toBe('HISTORY_SCOPE_CHANGED');
  });

  it('does not publish a read after the native user changes even if bridge context appears unchanged', async () => {
    nativeRead.mockImplementationOnce(async () => {
      nativeUserId = 'native-b';
      return ['must not publish'];
    });
    const response = await request(app).get('/');
    expect(response.status).toBe(403);
    expect(response.body.result).toBeUndefined();
  });

  it('never selects a newly switched native user as the storage owner during a pending read', async () => {
    const response = await request(app).get('/switch-owner/bound-a');
    expect(nativeRead).toHaveBeenCalledWith('native-a');
    expect(response.status).toBe(403);
    expect(response.body.storageOwnerId).toBeUndefined();
  });

  it('rejects an invalid missing RC restriction instead of falling back to Group history', async () => {
    restrictIds.mockResolvedValue(undefined);
    await request(app).get('/').expect(403);
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('rejects a changed RC selection even when the allowed ID set is unchanged', async () => {
    restrictIds.mockResolvedValue({ ids: [], scopeKey: 'rc-a', mode: 'include' });
    nativeRead.mockImplementation(async () => {
      restrictIds.mockResolvedValue({ ids: [], scopeKey: 'rc-b', mode: 'include' });
      return ['stale synthetic data'];
    });
    const response = await request(app).get('/').expect(403);
    expect(response.body.error_code).toBe('HISTORY_SCOPE_CHANGED');
  });

  it('fails closed when RC authorization fails before a native read', async () => {
    restrictIds.mockRejectedValue(new Error('synthetic restriction failure'));
    const response = await request(app).get('/').expect(503);
    expect(response.body.error_code).toBe('LEAF_HISTORY_FAILED');
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('does not publish native data if RC authorization fails during recheck', async () => {
    nativeRead.mockImplementation(async () => {
      restrictIds.mockRejectedValue(new Error('synthetic restriction failure'));
      return ['stale synthetic data'];
    });
    const response = await request(app).get('/').expect(503);
    expect(response.body).not.toHaveProperty('result');
    expect(response.body.error_code).toBe('LEAF_HISTORY_FAILED');
  });

  it('exposes exact current LEAF visibility to workspace consumers without substituting native access', async () => {
    ids = [];
    const response = await request(app).get('/workspace-visibility').expect(200);
    expect(response.body).toEqual({ allowed: [] });
    expect(context).toHaveBeenCalledWith('native-a', 'fixture-session');
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('does not acquire a LEAF session for native workspace visibility', async () => {
    const response = await request(app)
      .get('/workspace-visibility')
      .set('principal', 'local')
      .expect(200);
    expect(response.body).toEqual({});
    expect(context).not.toHaveBeenCalled();
    expect(readableIds).not.toHaveBeenCalled();
  });

  it('does not replace an empty allowed set with unrestricted history', async () => {
    ids = [];
    expect((await request(app).get('/')).body.allowed).toEqual([]);
    expect(nativeRead).toHaveBeenCalledWith([]);
  });

  it('rejects unbound or revoked direct IDs before reading native content', async () => {
    expect((await request(app).get('/unbound')).status).toBe(403);
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('rejects a missing bridge cookie before reading native content', async () => {
    const response = await request(app).get('/').set('bridge', 'missing');
    expect(response.status).toBe(401);
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('rejects a session revoked while the native read is pending without publishing its data', async () => {
    nativeRead.mockImplementationOnce(async () => {
      revoked = true;
      return ['must not publish'];
    });
    const response = await request(app).get('/bound-a');
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ success: false, error_code: 'SESSION_INVALID' });
    expect(response.body.result).toBeUndefined();
    expect(nativeRead).toHaveBeenCalledTimes(1);
  });

  it('rejects changed Group scope after a native read without silently trimming the answer', async () => {
    nativeRead.mockImplementationOnce(async () => {
      ids = [];
      return ['must not publish'];
    });
    const response = await request(app).get('/');
    expect(response.status).toBe(403);
    expect(response.body.error_code).toBe('HISTORY_SCOPE_CHANGED');
    expect(response.body.result).toBeUndefined();
    expect(nativeRead).toHaveBeenCalledTimes(1);
  });

  it('fails closed for PostgreSQL failures rather than returning a successful empty list', async () => {
    failure = true;
    const response = await request(app).get('/');
    expect(response.status).toBe(503);
    expect(response.body.error_code).toBe('LEAF_HISTORY_FAILED');
    expect(nativeRead).not.toHaveBeenCalled();
  });

  it('returns an auth status for a reauthentication rejection from conversation history', async () => {
    context.mockRejectedValueOnce(new implementation.FoundationError('AUTH_REAUTH_REQUIRED'));
    const response = await request(app).get('/');
    expect(response.status).toBe(401);
    expect(response.body.error_code).toBe('AUTH_REAUTH_REQUIRED');
  });

  it('reports only an allowlisted router mount and never a dynamic conversation id', async () => {
    failure = true;
    const scopedApp = express();
    scopedApp.use((req, _res, next) => {
      req.cookies = { [LEAF_SESSION_COOKIE]: 'fixture-session' };
      next();
    });
    const router = express.Router();
    router.use(history.prepare);
    router.get('/:conversationId', (_req, res) => {
      res.json({ ok: true });
    });
    scopedApp.use('/api/messages', router);

    const response = await request(scopedApp).get(
      '/api/messages/private-conversation-id?secret=value',
    );
    expect(response.status).toBe(503);
    expect(reportFailure).toHaveBeenCalledWith(
      'LEAF_HISTORY_FAILED',
      expect.objectContaining({
        subsystem: 'conversation_history',
        phase: 'session_validation',
        request_method: 'GET',
        request_path: '/api/messages',
      }),
    );
    expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('private-conversation-id');
    expect(JSON.stringify(reportFailure.mock.calls)).not.toContain('secret=value');
  });

  it('preserves the history failure response when the diagnostic reporter throws', async () => {
    failure = true;
    reportFailure.mockImplementation(() => {
      throw new Error('telemetry unavailable');
    });
    const diagnostic = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const response = await request(app).get('/');
      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        success: false,
        error_code: 'LEAF_HISTORY_FAILED',
        write_allowed: false,
      });
      expect(reportFailure).toHaveBeenCalledWith(
        'LEAF_HISTORY_FAILED',
        expect.objectContaining({ request_path: 'unknown' }),
      );
      expect(diagnostic).toHaveBeenCalledWith(
        '[leaf-integration-diagnostic]',
        JSON.stringify({ kind: 'Error' }),
      );
      expect(nativeRead).not.toHaveBeenCalled();
    } finally {
      diagnostic.mockRestore();
    }
  });

  it('does not acquire a bridge or change ordinary non-LEAF reads', async () => {
    const response = await request(app).get('/unbound').set('principal', 'local');
    expect(response.status).toBe(200);
    expect(context).not.toHaveBeenCalled();
    expect(readableIds).not.toHaveBeenCalled();
  });
});
