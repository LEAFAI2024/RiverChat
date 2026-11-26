import type { ServerRequest } from '~/types';
import type { BrowserRole } from './role';
import { hasBrowserRoleReader, readBrowserRole } from './role';

function request(provider: string, role = 'USER'): ServerRequest {
  return { user: { id: 'user-1', provider, role } } as ServerRequest;
}

describe('Browser role resolution', () => {
  it('requires the request-scoped role reader for LEAF users', async () => {
    const getRoleByName = jest.fn(async () => null);
    expect(hasBrowserRoleReader({ getRoleByName })).toBe(true);
    await expect(readBrowserRole({ getRoleByName }, request('leaf'))).rejects.toThrow(
      'BROWSER_ROLE_SCOPE_UNAVAILABLE',
    );
    expect(getRoleByName).not.toHaveBeenCalled();
  });

  it('resolves LEAF roles through the authenticated request scope', async () => {
    const role: BrowserRole = { permissions: { BROWSER: { USE: true } } };
    const getRoleForRequest = jest.fn(async () => role);
    await expect(
      readBrowserRole({ getRoleForRequest }, request('leaf')),
    ).resolves.toBe(role);
    expect(getRoleForRequest).toHaveBeenCalledWith(expect.objectContaining({ user: expect.anything() }), 'USER');
  });

  it('uses the standard role reader for non-LEAF users', async () => {
    const role: BrowserRole = { permissions: { BROWSER: { USE: true } } };
    const getRoleByName = jest.fn(async () => role);
    await expect(readBrowserRole({ getRoleByName }, request('local'))).resolves.toBe(role);
    expect(getRoleByName).toHaveBeenCalledWith('USER');
  });

  it('denies requests without a role name', async () => {
    const getRoleForRequest = jest.fn(async () => null);
    await expect(readBrowserRole({ getRoleForRequest }, request('leaf', ' '))).resolves.toBeNull();
    expect(getRoleForRequest).not.toHaveBeenCalled();
  });
});
