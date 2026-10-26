import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { FoundationError } from '../foundation/types';
import { createLeafHistory } from './history';
import { LEAF_SESSION_COOKIE } from './http';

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
  let reportFailure: jest.Mock;
  let app: express.Express;

  beforeEach(() => {
    ids = ['bound-a'];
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
    const history = implementation.createLeafHistory({
      ready: Promise.resolve(),
      bridge: { context },
      conversations: { readableIds },
      getNativeUserId: () => 'native-a',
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
    app.get('/:id', async (req, res) => {
      if (!history.permits(req, res, req.params.id)) return;
      const result = await nativeRead();
      if (await history.verify(req, res)) res.json({ result });
    });
  });

  it('publishes only after acquiring and rechecking the same authenticated scope', async () => {
    const response = await request(app).get('/');
    expect(response.status).toBe(200);
    expect(response.body.allowed).toEqual(['bound-a']);
    expect(nativeRead).toHaveBeenCalledWith(['bound-a']);
    expect(context).toHaveBeenCalledTimes(2);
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
      expect(reportFailure).toHaveBeenCalledWith('LEAF_HISTORY_FAILED');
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
