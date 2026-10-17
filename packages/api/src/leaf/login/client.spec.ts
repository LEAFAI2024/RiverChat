import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LeafLoginClient } from './client';

const sourceUser = {
  status_code: 1,
  id_user: '17',
  user_email: 'a@example.org',
  user_name: '',
  user_fullname: '',
  user_role_codes: { '3': ['ROLE_COMMUNITY_MANAGER'] },
};

describe('LEAF login contract over real HTTP', () => {
  let profile: object;
  let loginResponse: object;
  let membership: object;
  let unavailablePaths: Set<string>;
  let requests: Array<{ path: string; fields: URLSearchParams }>;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk.toString();
    requests.push({ path: request.url!, fields: new URLSearchParams(body) });
    response.setHeader('Content-Type', 'application/json');
    if (unavailablePaths.has(request.url!)) {
      response.statusCode = 503;
      response.end(JSON.stringify({ status_code: 0 }));
      return;
    }
    const responses: { [path: string]: object } = {
      '/api/user/login': loginResponse,
      '/api/user/view': profile,
      '/api/user/group': membership,
    };
    response.end(JSON.stringify(responses[request.url!]));
  });
  let client: LeafLoginClient;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    client = new LeafLoginClient({
      baseUrl: `http://127.0.0.1:${address.port}/api/`,
      getAppSecret: () => 'test-app-secret',
    });
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  beforeEach(() => {
    requests = [];
    unavailablePaths = new Set();
    profile = sourceUser;
    loginResponse = { ...sourceUser, session_token: 'opaque-test-session' };
    membership = { status_code: 1, group: [{ id_group: 3, group_name: 'Test group' }] };
  });

  it('authenticates from the login response and verifies group roles separately', async () => {
    const result = await client.authenticate('a@example.org', ' spaces&+password ');
    expect(result).toEqual({
      leafUserId: '17',
      email: 'a@example.org',
      name: '',
      sessionToken: 'opaque-test-session',
    });
    const verified = await client.verify(result.sessionToken, result.leafUserId);
    expect(verified.memberships).toEqual([
      { groupId: '3', name: 'Test group', roles: ['ROLE_COMMUNITY_MANAGER'] },
    ]);
    expect(requests[0].fields.get('user_password')).toBe(' spaces&+password ');
    expect(
      requests.every((request) => request.fields.get('app_secret') === 'test-app-secret'),
    ).toBe(true);
    expect(
      requests
        .slice(1)
        .every((request) => request.fields.get('session_token') === 'opaque-test-session'),
    ).toBe(true);
  });

  it('uses the verified full name when the account name is blank', async () => {
    loginResponse = {
      ...sourceUser,
      user_fullname: '  Alice Example  ',
      session_token: 'opaque-test-session',
    };
    const result = await client.authenticate('a@example.org', 'password');
    expect(result.leafUserId).toBe('17');
    expect(result.name).toBe('');
    expect(result.displayName).toBe('Alice Example');
  });

  it('prefers the verified full name over the account name for display', async () => {
    loginResponse = {
      ...sourceUser,
      user_name: 'alice17',
      user_fullname: 'Alice Example',
      session_token: 'opaque-test-session',
    };
    const result = await client.authenticate('a@example.org', 'password');
    expect(result.name).toBe('alice17');
    expect(result.displayName).toBe('Alice Example');
  });

  it('falls back to the verified account name when the full name is blank', async () => {
    loginResponse = {
      ...sourceUser,
      user_name: 'Alice',
      user_fullname: '  ',
      session_token: 'opaque-test-session',
    };
    const result = await client.authenticate('a@example.org', 'password');
    expect(result.displayName).toBe('Alice');
  });

  it('accepts a source-confirmed account with no groups and no roles', async () => {
    profile = { ...sourceUser, user_role_codes: [] };
    membership = { status_code: '1', group: [] };
    expect((await client.verify('opaque-test-session', '17')).memberships).toEqual([]);
  });

  it('authenticates when profile and membership endpoints are unavailable, while verify remains fail-closed', async () => {
    unavailablePaths = new Set(['/api/user/view', '/api/user/group']);
    loginResponse = {
      ...sourceUser,
      id_user: '27',
      user_email: 'trusted@example.org',
      user_name: 'trusted-login-name',
      user_fullname: 'Trusted Login User',
      session_token: 'opaque-login-session',
    };

    const authenticated = await client.authenticate('a@example.org', 'password');

    expect(authenticated).toMatchObject({
      leafUserId: '27',
      email: 'trusted@example.org',
      name: 'trusted-login-name',
      displayName: 'Trusted Login User',
      sessionToken: 'opaque-login-session',
    });
    expect(requests.map(({ path }) => path)).toEqual(['/api/user/login']);

    await expect(
      client.verify(authenticated.sessionToken, authenticated.leafUserId),
    ).rejects.toMatchObject({ code: 'LOGIN_HTTP_FAILED' });
    expect(requests.map(({ path }) => path)).toEqual(
      expect.arrayContaining(['/api/user/login', '/api/user/view', '/api/user/group']),
    );
  });

  it('accepts synthetic valid identity and five memberships while exact empty source code confers no role', async () => {
    profile = {
      ...sourceUser,
      user_role_codes: {
        '114': ['nonempty'],
        '764': [''],
        '3': ['ROLE_COMMUNITY_MANAGER'],
        '5': [],
      },
      user_roles: { '764': ['Synthetic Manager display name must not grant authority'] },
    };
    membership = {
      status_code: 1,
      group: ['114', '764', '20', '3', '5'].map((id_group) => ({
        id_group,
        group_name: `Synthetic Group ${id_group}`,
      })),
    };
    const result = await client.verify('opaque-test-session', '17');
    expect(result.leafUserId).toBe('17');
    expect(result.memberships).toEqual([
      { groupId: '114', name: 'Synthetic Group 114', roles: ['nonempty'] },
      { groupId: '764', name: 'Synthetic Group 764', roles: [] },
      { groupId: '20', name: 'Synthetic Group 20', roles: [] },
      { groupId: '3', name: 'Synthetic Group 3', roles: ['ROLE_COMMUNITY_MANAGER'] },
      { groupId: '5', name: 'Synthetic Group 5', roles: [] },
    ]);
  });

  it.each([
    ['ROLE_COMMUNITY_MANAGER', ''],
    ['', 'ROLE_COMMUNITY_MANAGER'],
    ['', ''],
  ])(
    'any exact blank in a group denies that whole group, not a filtered partial role list: %j',
    async (...codes) => {
      profile = {
        ...sourceUser,
        user_role_codes: { '3': codes, '114': ['nonempty'] },
      };
      membership = {
        status_code: 1,
        group: [
          { id_group: 3, group_name: 'Test group' },
          { id_group: 114, group_name: 'Synthetic other group' },
        ],
      };
      expect((await client.verify('opaque-test-session', '17')).memberships).toEqual([
        { groupId: '3', name: 'Test group', roles: [] },
        { groupId: '114', name: 'Synthetic other group', roles: ['nonempty'] },
      ]);
    },
  );

  it.each([' ', '\t', '\n', ' ROLE_COMMUNITY_MANAGER', 'ROLE_COMMUNITY_MANAGER ', 'ROLE MANAGER'])(
    'rejects whitespace role code without trimming or creating an alias: %j',
    async (code) => {
      profile = { ...sourceUser, user_role_codes: { '3': [code] } };
      await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
        code: 'INVALID_LOGIN_RESPONSE',
      });
    },
  );

  it.each([
    { '3': ['ROLE_COMMUNITY_MANAGER', null] },
    { '3': ['', 7] },
    { '3': [false] },
    { '3': [{}] },
    { '3': [['ROLE_COMMUNITY_MANAGER']] },
    { '3': 'ROLE_COMMUNITY_MANAGER' },
    null,
    ['ROLE_COMMUNITY_MANAGER'],
  ])(
    'rejects malformed role types for the whole identity, never filtering them: %j',
    async (codes) => {
      profile = { ...sourceUser, user_role_codes: codes };
      await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
        code: 'INVALID_LOGIN_RESPONSE',
      });
    },
  );

  it('group refresh denial fails verification without being classified as login denial', async () => {
    profile = { ...sourceUser, user_role_codes: { '3': [''] } };
    membership = { status_code: 0, group: [] };
    await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
      code: 'LEAF_GROUP_REFRESH_DENIED',
    });
  });

  it('profile refresh denial fails verification without being classified as login denial', async () => {
    profile = { ...sourceUser, status_code: 0 };
    await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
      code: 'LEAF_PROFILE_REFRESH_DENIED',
    });
  });

  it('verify rejects a profile whose user ID differs from the authenticated login ID', async () => {
    profile = { ...sourceUser, id_user: '18' };
    await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
      code: 'LOGIN_IDENTITY_MISMATCH',
    });
  });

  it('rejects missing role-code source rather than interpreting display role names', async () => {
    profile = { ...sourceUser, user_role_codes: undefined, user_roles: { '3': ['Manager'] } };
    await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
      code: 'INVALID_LOGIN_RESPONSE',
    });
  });

  it('rejects duplicate group membership', async () => {
    membership = {
      status_code: 1,
      group: [
        { id_group: '3', group_name: 'One' },
        { id_group: '3', group_name: 'Two' },
      ],
    };
    await expect(client.verify('opaque-test-session', '17')).rejects.toMatchObject({
      code: 'AMBIGUOUS_LOGIN_MEMBERSHIP',
    });
  });

  it('reports rejected credentials without exposing response details', async () => {
    loginResponse = { status_code: 0, message: 'sensitive-upstream-detail' };
    await expect(client.authenticate('a@example.org', 'password')).rejects.toThrow(
      'LEAF_AUTHORIZATION_FAILED',
    );
  });

  it('rejects missing identity and missing token', async () => {
    loginResponse = { ...sourceUser, id_user: undefined, session_token: 'test' };
    await expect(client.authenticate('a@example.org', 'password')).rejects.toThrow(
      'INVALID_LOGIN_RESPONSE',
    );
    loginResponse = sourceUser;
    await expect(client.authenticate('a@example.org', 'password')).rejects.toThrow(
      'INVALID_LOGIN_RESPONSE',
    );
  });

  it('rejects non-loopback HTTP login endpoints', () => {
    expect(
      () =>
        new LeafLoginClient({
          baseUrl: 'http://cloud.leaf.com.my/api/',
          getAppSecret: () => 'test',
        }),
    ).toThrow('INVALID_LOGIN_ENDPOINT');
  });
});
