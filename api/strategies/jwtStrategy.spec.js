const { SystemRoles } = require('librechat-data-provider');

let capturedVerifyCallback;
let capturedStrategyOptions;
const mockRunAsSystem = jest.fn((callback) => callback());
jest.mock('passport-jwt', () => ({
  Strategy: jest.fn((opts, verifyCallback) => {
    capturedStrategyOptions = opts;
    capturedVerifyCallback = verifyCallback;
    return { name: 'jwt' };
  }),
  ExtractJwt: {
    fromAuthHeaderAsBearerToken: jest.fn(() => 'mock-extractor'),
  },
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
  runAsSystem: mockRunAsSystem,
}));

jest.mock('@librechat/api', () => ({
  AGENT_TRIGGER_SCOPE: 'agent_trigger',
  ...jest.requireActual('../../packages/api/src/leaf/login/guards'),
}));

jest.mock('~/models', () => ({
  getUserById: jest.fn(),
  updateUser: jest.fn(),
}));

const jwtLogin = require('./jwtStrategy');
const { getUserById, updateUser } = require('~/models');

function request(overrides = {}) {
  return {
    method: 'GET',
    originalUrl: '/api/user',
    headers: {},
    ...overrides,
  };
}

function invokeVerify(payload, req = request()) {
  return new Promise((resolve, reject) => {
    capturedVerifyCallback(req, payload, (err, user, info) => {
      if (err) {
        return reject(err);
      }
      resolve({ user, info });
    });
  });
}

describe('jwtStrategy', () => {
  const originalLeafFlag = process.env.LEAF_LOGIN_ENABLED;
  afterEach(() => {
    if (originalLeafFlag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
    else process.env.LEAF_LOGIN_ENABLED = originalLeafFlag;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    updateUser.mockResolvedValue({});
    jwtLogin();
  });

  it('coerces missing idOnTheSource to null for local users', async () => {
    getUserById.mockResolvedValue({
      _id: { toString: () => 'user-1' },
      role: SystemRoles.USER,
    });

    const { user } = await invokeVerify({ id: 'user-1' });

    expect(user.id).toBe('user-1');
    expect(user.idOnTheSource).toBeNull();
    expect(capturedStrategyOptions.passReqToCallback).toBe(true);
  });
  it.each(['false', undefined])(
    'rejects retained Leaf native principal when flag is %s before user mutation',
    async (flag) => {
      if (flag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = flag;
      const principal = { _id: { toString: () => 'synthetic-leaf-user' }, provider: 'leaf' };
      getUserById.mockResolvedValue(principal);
      const result = await invokeVerify({ id: 'synthetic-leaf-user' });
      expect(result).toEqual({
        user: false,
        info: { message: 'LEAF login is disabled', code: 'LEAF_LOGIN_DISABLED' },
      });
      expect(updateUser).not.toHaveBeenCalled();
      expect(principal).not.toHaveProperty('id');
    },
  );
  it.each(['true', 'false', undefined])(
    'retains local native authentication with flag %s',
    async (flag) => {
      if (flag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = flag;
      getUserById.mockResolvedValue({
        _id: { toString: () => 'synthetic-local-user' },
        provider: 'local',
        role: SystemRoles.USER,
      });
      expect((await invokeVerify({ id: 'synthetic-local-user' })).user.id).toBe(
        'synthetic-local-user',
      );
    },
  );
  describe.each(['false', undefined])('disabled cleanup authentication, flag %s', (flag) => {
    beforeEach(() => {
      if (flag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
      else process.env.LEAF_LOGIN_ENABLED = flag;
      getUserById.mockResolvedValue({
        _id: { toString: () => 'synthetic-leaf-owner' },
        provider: 'leaf',
        tenantId: 'tenant-a',
      });
    });
    it.each(['/api/agents/chat/abort', '/api/agents/chat/steer/cancel'])(
      'authenticates only POST cleanup %s without role writes',
      async (url) => {
        const result = await invokeVerify(
          { id: 'synthetic-leaf-owner' },
          request({ method: 'POST', originalUrl: `${url}?source=owner` }),
        );
        expect(result.user).toMatchObject({
          id: 'synthetic-leaf-owner',
          provider: 'leaf',
          tenantId: 'tenant-a',
        });
        expect(updateUser).not.toHaveBeenCalled();
      },
    );
    it.each([
      ['GET', '/api/agents/chat/abort'],
      ['POST', '/api/agents/chat/abort/extra'],
      ['POST', '/other/api/agents/chat/abort'],
      ['POST', '/api/agents/chat/agents?next=/api/agents/chat/abort'],
      ['POST', '/api/agents/chat/resume'],
      ['POST', '/api/agents/chat/steer'],
      ['POST', '/api/agents/chat/steer/arm'],
      ['POST', '/api/agents/chat/steer/deliver'],
      ['GET', '/api/agents/chat/stream/conversation'],
    ])('still rejects %s %s', async (method, originalUrl) => {
      expect(
        (await invokeVerify({ id: 'synthetic-leaf-owner' }, request({ method, originalUrl }))).user,
      ).toBe(false);
      expect(updateUser).not.toHaveBeenCalled();
    });
    it('does not extend trigger-scoped tokens to cleanup', async () => {
      expect(
        (
          await invokeVerify(
            { id: 'synthetic-leaf-owner', scope: 'agent_trigger' },
            request({
              method: 'POST',
              originalUrl: '/api/agents/chat/abort',
              headers: { 'x-lc-agent-trigger': '1' },
            }),
          )
        ).user,
      ).toBe(false);
      expect(getUserById).not.toHaveBeenCalled();
    });
  });
  it('enabled Leaf native principal remains authenticated for downstream scope enforcement', async () => {
    process.env.LEAF_LOGIN_ENABLED = 'true';
    getUserById.mockResolvedValue({
      _id: { toString: () => 'synthetic-leaf-user' },
      provider: 'leaf',
      role: SystemRoles.USER,
    });
    expect((await invokeVerify({ id: 'synthetic-leaf-user' })).user.provider).toBe('leaf');
  });

  it('runs globally scoped authentication reads and writes in system context', async () => {
    getUserById.mockResolvedValue({
      _id: { toString: () => 'user-system' },
    });

    const { user } = await invokeVerify({ id: 'user-system' });

    expect(user).toMatchObject({ id: 'user-system', role: SystemRoles.USER });
    expect(mockRunAsSystem).toHaveBeenCalledTimes(2);
    expect(getUserById).toHaveBeenCalledWith(
      'user-system',
      '-password -__v -totpSecret -backupCodes +agentTriggerDeletionStartedAt',
    );
    expect(updateUser).toHaveBeenCalledWith('user-system', { role: SystemRoles.USER });
  });

  it('preserves a stored idOnTheSource for federated users', async () => {
    getUserById.mockResolvedValue({
      _id: { toString: () => 'user-2' },
      role: SystemRoles.USER,
      idOnTheSource: 'entra-oid-123',
    });

    const { user } = await invokeVerify({ id: 'user-2' });

    expect(user.idOnTheSource).toBe('entra-oid-123');
  });

  it('returns false when no user is found', async () => {
    getUserById.mockResolvedValue(null);

    const { user } = await invokeVerify({ id: 'missing' });

    expect(user).toBe(false);
  });

  it('accepts a scoped trigger token only on an exact marked admission route', async () => {
    getUserById.mockResolvedValue({
      _id: { toString: () => 'user-3' },
      role: SystemRoles.USER,
    });

    const { user } = await invokeVerify(
      { id: 'user-3', scope: 'agent_trigger' },
      request({
        method: 'POST',
        originalUrl: '/trusted/base/api/agents/chat/agents?source=delivery',
        headers: { 'x-lc-agent-trigger': '1' },
      }),
    );

    expect(user.id).toBe('user-3');
  });

  it.each([
    ['an unrelated route', request({ method: 'POST', originalUrl: '/api/user' })],
    [
      'a missing transport marker',
      request({ method: 'POST', originalUrl: '/api/agents/chat/agents' }),
    ],
    [
      'a non-POST request',
      request({
        method: 'GET',
        originalUrl: '/api/agents/chat/steer/deliver',
        headers: { 'x-lc-agent-trigger': '1' },
      }),
    ],
  ])('rejects a scoped trigger token on %s', async (_label, req) => {
    const { user, info } = await invokeVerify({ id: 'user-3', scope: 'agent_trigger' }, req);

    expect(user).toBe(false);
    expect(info).toEqual({ message: 'Agent trigger token is not valid for this endpoint' });
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('rejects ordinary and trigger-scoped tokens while account deletion is fenced', async () => {
    getUserById.mockResolvedValue({
      _id: { toString: () => 'user-3' },
      role: SystemRoles.USER,
      agentTriggerDeletionStartedAt: new Date('2026-08-17T12:00:00.000Z'),
    });

    const ordinary = await invokeVerify({ id: 'user-3' });
    const trigger = await invokeVerify(
      { id: 'user-3', scope: 'agent_trigger' },
      request({
        method: 'POST',
        originalUrl: '/api/agents/chat/steer/deliver',
        headers: { 'x-lc-agent-trigger': '1' },
      }),
    );

    expect(ordinary).toEqual({
      user: false,
      info: {
        message: 'Account deletion is in progress',
        code: 'ACCOUNT_DELETION_IN_PROGRESS',
      },
    });
    expect(trigger).toEqual({
      user: false,
      info: {
        message: 'Account deletion is in progress',
        code: 'ACCOUNT_DELETION_IN_PROGRESS',
      },
    });
    expect(getUserById).toHaveBeenCalledWith(
      'user-3',
      '-password -__v -totpSecret -backupCodes +agentTriggerDeletionStartedAt',
    );
  });
});
