import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import type { AxiosError, InternalAxiosRequestConfig } from 'axios';
import {
  captureLeafRequestLifetime,
  lockForLeafReauthenticationFailure,
  prepareLeafRequest,
  setLeafRequestProviderActive,
} from './requestLifetime';
import {
  beginLeafSession,
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
} from './session';

const request = (url: string, baseURL?: string) => ({ url, baseURL }) as InternalAxiosRequestConfig;
const authFailure = (config: InternalAxiosRequestConfig) =>
  ({
    isAxiosError: true,
    config,
    response: { status: 401, data: { error_code: 'AUTH_REAUTH_REQUIRED' } },
  }) as AxiosError;

describe('Leaf auth failure request lifetime', () => {
  afterEach(() => {
    setLeafRequestProviderActive(false);
    lockActiveLeafSession();
  });

  it('does not let an old request lock a newly authenticated session', () => {
    beginLeafSession('account-A');
    const oldRequest = request('/api/convos');
    captureLeafRequestLifetime(oldRequest);
    beginLeafSession('account-B');

    expect(lockForLeafReauthenticationFailure(authFailure(oldRequest))).toBe(false);
    expect(isLeafSessionCurrent(captureLeafSession('account-B'))).toBe(true);
  });

  it('lets only the first concurrent rejection lock the session that started both requests', () => {
    beginLeafSession('account-A');
    const first = request('/api/messages');
    const second = request('/api/auth/leaf/context');
    captureLeafRequestLifetime(first);
    captureLeafRequestLifetime(second);

    expect(lockForLeafReauthenticationFailure(authFailure(first))).toBe(true);
    expect(lockForLeafReauthenticationFailure(authFailure(second))).toBe(false);
  });

  it('does not lock on non-Leaf requests or authority availability failures', () => {
    beginLeafSession('account-A');
    const nonLeafRequest = request('/api/files');
    captureLeafRequestLifetime(nonLeafRequest);
    expect(lockForLeafReauthenticationFailure(authFailure(nonLeafRequest))).toBe(false);

    const leafRequest = request('/api/auth/leaf/context');
    captureLeafRequestLifetime(leafRequest);
    const unavailable = {
      isAxiosError: true,
      config: leafRequest,
      response: { status: 503, data: { error_code: 'AUTHORITY_UNAVAILABLE' } },
    } as AxiosError;
    expect(lockForLeafReauthenticationFailure(unavailable)).toBe(false);
    expect(isLeafSessionCurrent(captureLeafSession('account-A'))).toBe(true);
  });

  it.each([
    { url: '/api/convos?limit=10' },
    { url: 'api/convos?limit=10', baseURL: '/librechat' },
    { url: 'https://local.test/api/messages?limit=10' },
    { url: '/api/auth/leaf/context?accountId=private' },
  ])('tags Axios URL $url with the starting Leaf lifetime', ({ url, baseURL }) => {
    beginLeafSession('account-A');
    const config = request(url, baseURL);
    captureLeafRequestLifetime(config);
    expect(lockForLeafReauthenticationFailure(authFailure(config))).toBe(true);
  });

  it('locks the matching session through the real QueryCache error callback', async () => {
    beginLeafSession('account-A');
    const config = request('/api/convos');
    captureLeafRequestLifetime(config);
    const client = new QueryClient({
      queryCache: new QueryCache({ onError: lockForLeafReauthenticationFailure }),
      defaultOptions: { queries: { retry: false } },
    });
    const error = authFailure(config);

    await expect(
      client.fetchQuery({ queryKey: ['leaf-history'], queryFn: async () => Promise.reject(error) }),
    ).rejects.toBe(error);
    expect(isLeafSessionCurrent(captureLeafSession('account-A'))).toBe(false);
    client.clear();
  });

  it('locks the matching session through the real MutationCache error callback', async () => {
    beginLeafSession('account-A');
    const config = request('/api/auth/leaf/context');
    captureLeafRequestLifetime(config);
    const mutationCache = new MutationCache({ onError: lockForLeafReauthenticationFailure });
    const client = new QueryClient({ mutationCache });
    const error = authFailure(config);
    const mutation = mutationCache.build(client, {
      mutationFn: async () => Promise.reject(error),
    });

    await expect(mutation.execute()).rejects.toBe(error);
    expect(isLeafSessionCurrent(captureLeafSession('account-A'))).toBe(false);
    client.clear();
  });

  it('stops shared history requests after the active Leaf session is locked', () => {
    beginLeafSession('account-A');
    setLeafRequestProviderActive(true);
    lockActiveLeafSession();

    expect(() => prepareLeafRequest(request('/api/convos'))).toThrow('LEAF_SESSION_LOCKED');
    expect(() => prepareLeafRequest(request('/api/messages/conversation-A'))).toThrow(
      'LEAF_SESSION_LOCKED',
    );
    expect(() => prepareLeafRequest(request('/api/auth/leaf/context'))).not.toThrow();
  });

  it('does not suppress shared history requests for non-Leaf providers', () => {
    beginLeafSession('account-A');
    lockActiveLeafSession();
    setLeafRequestProviderActive(false);

    expect(() => prepareLeafRequest(request('/api/convos'))).not.toThrow();
  });
});
