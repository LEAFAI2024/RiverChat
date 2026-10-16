/* eslint-disable @typescript-eslint/no-explicit-any */
import axios, { AxiosError } from 'axios';
import type { AxiosRequestConfig } from 'axios';
import type * as t from './types';
import { setTokenHeader } from './headers-helpers';
import * as endpoints from './api-endpoints';
import {
  canRefreshAuthContext,
  captureAuthAttempt,
  isAuthAttemptCurrent,
  isTransientAuthError,
} from './auth-lifetime';

async function _get<T>(url: string, options?: AxiosRequestConfig): Promise<T> {
  const response = await axios.get(url, { ...options });
  return response.data;
}

async function _getResponse<T>(url: string, options?: AxiosRequestConfig): Promise<T> {
  return await axios.get(url, { ...options });
}

async function _post(url: string, data?: any, options?: AxiosRequestConfig) {
  const response = await axios.post(url, JSON.stringify(data), {
    ...options,
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

async function _postMultiPart(url: string, formData: FormData, options?: AxiosRequestConfig) {
  const response = await axios.post(url, formData, {
    ...options,
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data;
}

async function _postTTS(url: string, formData: FormData, options?: AxiosRequestConfig) {
  const response = await axios.post(url, formData, {
    ...options,
    headers: { 'Content-Type': 'multipart/form-data' },
    responseType: 'arraybuffer',
  });
  return response.data;
}

async function _put(url: string, data?: any) {
  const response = await axios.put(url, JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

async function _delete<T>(url: string): Promise<T> {
  const response = await axios.delete(url);
  return response.data;
}

async function _deleteWithOptions<T>(url: string, options?: AxiosRequestConfig): Promise<T> {
  const response = await axios.delete(url, { ...options });
  return response.data;
}

async function _patch(url: string, data?: any) {
  const response = await axios.patch(url, JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

const AUTH_RECOVERY_EVENT = 'authRecovery';
const AUTH_REDIRECT_EVENT = 'authRedirectStarted';
const AUTH_REDIRECT_STORAGE_KEY = 'librechat.auth.redirect.startedAt';
const AUTH_REDIRECT_DEDUPE_MS = 15_000;
const TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;
const AUTH_REFRESH_DEADLINE_MS = 10_000;

type RetryableAxiosRequestConfig = AxiosRequestConfig & { _retry?: boolean; _authAttempt?: number };

type AuthRecoveryState = {
  lastRedirectStartedAt: number;
  refreshPromise: Promise<string | null> | null;
  refreshAttempt?: number;
};

type AuthRecoveryWindow = Window & {
  __librechatAuthRecovery?: AuthRecoveryState;
  __librechatAuthInterceptors?: { request: number; response: number };
};

const refreshToken = async (retry?: boolean): Promise<t.TRefreshTokenResponse | undefined> => {
  const attempt = captureAuthAttempt();
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const expired = () => new AxiosError('Authentication refresh timed out', 'ECONNABORTED');
  const send = () => {
    if (!isAuthAttemptCurrent(attempt)) throw new Error('AUTH_LIFETIME_RETIRED');
    if (controller.signal.aborted) throw expired();
    return _post(endpoints.refreshToken(retry), undefined, {
      signal: controller.signal,
      timeout: AUTH_REFRESH_DEADLINE_MS,
    });
  };
  try {
    const pending =
      typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks.request(
            'librechat-auth-cookie-refresh',
            { signal: controller.signal },
            send,
          )
        : send();
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(expired());
        }, AUTH_REFRESH_DEADLINE_MS);
      }),
    ]);
  } catch (error) {
    if (controller.signal.aborted) throw expired();
    throw error;
  } finally {
    if (deadline !== undefined) clearTimeout(deadline);
  }
};

const SHARE_PAGE_PATH_REGEX = /^\/share\/[^/]+\/?$/;
const SHARED_MESSAGES_PATH_REGEX = /^\/api\/share\/[^/]+$/;
const SHARE_FORK_PATH_REGEX = /^\/api\/share\/[^/]+\/fork$/;

const normalizePathname = (pathname: string) =>
  pathname.startsWith('/') ? pathname : `/${pathname}`;

const stripBasePath = (pathname: string) => {
  const normalizedPathname = normalizePathname(pathname);
  const baseUrl = endpoints.apiBaseUrl();
  if (!baseUrl) {
    return normalizedPathname;
  }

  const normalizedBaseUrl = normalizePathname(baseUrl);
  if (
    normalizedPathname === normalizedBaseUrl ||
    normalizedPathname.startsWith(`${normalizedBaseUrl}/`)
  ) {
    return normalizedPathname.slice(normalizedBaseUrl.length) || '/';
  }
  return normalizedPathname;
};

const isSharePage = () => SHARE_PAGE_PATH_REGEX.test(stripBasePath(window.location.pathname));

const getRequestPathname = (url?: string) => {
  if (typeof url !== 'string') {
    return '';
  }
  try {
    return new URL(url, window.location.origin).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? '';
  }
};

const isSharedMessagesRequest = (url?: string, method?: string) =>
  method?.toLowerCase() === 'get' &&
  SHARED_MESSAGES_PATH_REGEX.test(stripBasePath(getRequestPathname(url)));

/** The "continue this chat" fork is a deliberate authenticated action initiated
 *  from a share page, so it must reach auth recovery/redirect like the shared
 *  data request — otherwise a logged-out (or cold-loaded) viewer's 401 is
 *  rejected silently instead of routing them through login. */
const isShareForkRequest = (url?: string, method?: string) =>
  method?.toLowerCase() === 'post' &&
  SHARE_FORK_PATH_REGEX.test(stripBasePath(getRequestPathname(url)));

const dispatchTokenUpdatedEvent = (token: string, attempt = captureAuthAttempt()) => {
  if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return false;
  setTokenHeader(token);
  clearAuthRedirectStartedAt();
  window.dispatchEvent(new CustomEvent('tokenUpdated', { detail: token }));
  return true;
};

const getAuthRecoveryState = (): AuthRecoveryState => {
  const browserWindow = window as AuthRecoveryWindow;
  browserWindow.__librechatAuthRecovery ??= {
    lastRedirectStartedAt: 0,
    refreshPromise: null,
  };
  return browserWindow.__librechatAuthRecovery;
};

const getAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  try {
    const startedAt = window.localStorage.getItem(AUTH_REDIRECT_STORAGE_KEY);
    const storedStartedAt = startedAt != null ? Number(startedAt) : 0;
    const finiteStartedAt = Number.isFinite(storedStartedAt) ? storedStartedAt : 0;
    return Math.max(finiteStartedAt, state.lastRedirectStartedAt);
  } catch {
    return state.lastRedirectStartedAt;
  }
};

const setAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  state.lastRedirectStartedAt = Date.now();
  try {
    window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, String(state.lastRedirectStartedAt));
  } catch {
    // localStorage can be blocked in embedded/private contexts.
  }
};

const clearAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  state.lastRedirectStartedAt = 0;
  try {
    window.localStorage.removeItem(AUTH_REDIRECT_STORAGE_KEY);
  } catch {
    // Ignore unavailable storage.
  }
};

const isAuthRedirectInProgress = () => {
  const startedAt = getAuthRedirectStartedAt();
  return (
    Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < AUTH_REDIRECT_DEDUPE_MS
  );
};

const dispatchAuthRecoveryEvent = (state: 'started' | 'finished') => {
  window.dispatchEvent(new CustomEvent(AUTH_RECOVERY_EVENT, { detail: { state } }));
};

const setRequestAuthorizationHeader = (config: AxiosRequestConfig, token: string) => {
  const headers = (config.headers ?? {}) as Record<string, string>;
  headers['Authorization'] = `Bearer ${token}`;
  config.headers = headers;
};

const isAuthRecoveryEndpoint = (url?: string) =>
  url?.includes('/api/auth/2fa') === true ||
  url?.includes('/api/auth/logout') === true ||
  url?.includes('/api/auth/refresh') === true;

const startAuthRecovery = (retryRefresh?: boolean) => {
  const attempt = captureAuthAttempt();
  if (!canRefreshAuthContext()) return Promise.resolve(null);
  const state = getAuthRecoveryState();
  if (state.refreshPromise && state.refreshAttempt === attempt) {
    return state.refreshPromise;
  }

  dispatchAuthRecoveryEvent('started');
  const promise = refreshToken(retryRefresh)
    .then((response) => {
      if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return null;
      const token = response?.token ?? '';
      if (!token) {
        return null;
      }
      if (!dispatchTokenUpdatedEvent(token, attempt)) return null;
      return token;
    })
    .finally(() => {
      if (state.refreshPromise !== promise) return;
      state.refreshPromise = null;
      state.refreshAttempt = undefined;
      if (isAuthAttemptCurrent(attempt)) dispatchAuthRecoveryEvent('finished');
    });
  state.refreshPromise = promise;
  state.refreshAttempt = attempt;
  return promise;
};

const redirectToLoginOnce = () => {
  if (isAuthRedirectInProgress()) {
    return;
  }

  const href = endpoints.apiBaseUrl() + endpoints.buildLoginRedirectUrl();
  setAuthRedirectStartedAt();
  window.dispatchEvent(new CustomEvent(AUTH_REDIRECT_EVENT, { detail: { href } }));
  window.location.href = href;
};

const getBearerToken = () => {
  const authorization = axios.defaults.headers.common['Authorization'];
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return null;
  }
  return authorization.slice('Bearer '.length);
};

const getJwtExpiryMs = (token: string) => {
  const payload = token.split('.')[1];
  if (!payload) {
    return null;
  }

  try {
    const normalizedPayload = payload.replace(/-/g, '+').replace(/_/g, '/');
    const paddedPayload = normalizedPayload.padEnd(
      normalizedPayload.length + ((4 - (normalizedPayload.length % 4)) % 4),
      '=',
    );
    const decodedPayload = JSON.parse(window.atob(paddedPayload)) as { exp?: number };
    return typeof decodedPayload.exp === 'number' ? decodedPayload.exp * 1000 : null;
  } catch {
    return null;
  }
};

const shouldRefreshBeforeRequest = (url?: string) => {
  if (!canRefreshAuthContext() || isAuthRecoveryEndpoint(url) || isAuthRedirectInProgress()) {
    return false;
  }

  const token = getBearerToken();
  if (!token) {
    return false;
  }

  const expiresAt = getJwtExpiryMs(token);
  if (expiresAt == null) {
    return false;
  }

  const timeUntilExpiry = expiresAt - Date.now();
  return timeUntilExpiry > 0 && timeUntilExpiry <= TOKEN_REFRESH_BUFFER_MS;
};

const refreshBeforeRequest = async (url?: string) => {
  const state = getAuthRecoveryState();
  if (
    state.refreshPromise &&
    state.refreshAttempt === captureAuthAttempt() &&
    canRefreshAuthContext() &&
    !isAuthRecoveryEndpoint(url)
  ) {
    return state.refreshPromise;
  }

  if (!shouldRefreshBeforeRequest(url)) {
    return null;
  }

  return startAuthRecovery(false);
};

const withAuthorization = (options: RequestInit | undefined, token: string | null): RequestInit => {
  const headers = new Headers(options?.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return { ...options, headers };
};

async function _authenticatedFetch(url: string, options?: RequestInit): Promise<Response> {
  if (typeof window === 'undefined') {
    return fetch(url, options);
  }

  const attempt = captureAuthAttempt();
  const token = (await refreshBeforeRequest(url)) ?? getBearerToken();
  if (!isAuthAttemptCurrent(attempt)) throw new Error('AUTH_LIFETIME_RETIRED');
  const response = await fetch(url, withAuthorization(options, token));
  if (
    !isAuthAttemptCurrent(attempt) ||
    !canRefreshAuthContext() ||
    response.status !== 401 ||
    isAuthRecoveryEndpoint(url) ||
    isAuthRedirectInProgress() ||
    !getBearerToken()
  ) {
    return response;
  }

  let refreshedToken: string | null;
  try {
    refreshedToken = await startAuthRecovery(false);
  } catch (error) {
    if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return response;
    if (!isTransientAuthError(error) && isAuthAttemptCurrent(attempt) && canRefreshAuthContext())
      redirectToLoginOnce();
    throw error;
  }

  if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return response;
  if (!refreshedToken) {
    redirectToLoginOnce();
    return response;
  }

  await response.body?.cancel().catch(() => undefined);
  if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return response;
  return fetch(url, withAuthorization(options, refreshedToken));
}

if (typeof window !== 'undefined') {
  const browserWindow = window as AuthRecoveryWindow;
  const previousInterceptors = browserWindow.__librechatAuthInterceptors;
  if (previousInterceptors) {
    axios.interceptors.request.eject(previousInterceptors.request);
    axios.interceptors.response.eject(previousInterceptors.response);
  }
  const requestInterceptor = axios.interceptors.request.use(async (config) => {
    const attempt = captureAuthAttempt();
    (config as RetryableAxiosRequestConfig)._authAttempt = attempt;
    const token = await refreshBeforeRequest(config.url);
    if (!isAuthAttemptCurrent(attempt)) throw new Error('AUTH_LIFETIME_RETIRED');
    if (token) {
      setRequestAuthorizationHeader(config, token);
    }
    return config;
  });

  const responseInterceptor = axios.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config as RetryableAxiosRequestConfig | undefined;
      if (!error.response) {
        return Promise.reject(error);
      }
      if (!originalRequest) {
        return Promise.reject(error);
      }
      const attempt = originalRequest._authAttempt ?? captureAuthAttempt();
      if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return Promise.reject(error);

      if (isAuthRecoveryEndpoint(originalRequest.url)) {
        return Promise.reject(error);
      }

      /** Skip refresh when the Authorization header has been cleared (e.g. during logout),
       *  but allow the shared link data request to proceed so private shares can still
       *  recover auth/redirect without unrelated share-page queries forcing login. */
      if (
        !axios.defaults.headers.common['Authorization'] &&
        !(
          isSharePage() &&
          (isSharedMessagesRequest(originalRequest.url, originalRequest.method) ||
            isShareForkRequest(originalRequest.url, originalRequest.method))
        )
      ) {
        return Promise.reject(error);
      }

      if (isAuthRedirectInProgress()) {
        return Promise.reject(error);
      }

      if (error.response.status === 401 && !originalRequest._retry) {
        const hasActiveRecovery = getAuthRecoveryState().refreshPromise != null;
        if (!hasActiveRecovery) {
          console.warn('401 error, refreshing token');
        }
        originalRequest._retry = true;

        try {
          const token = await startAuthRecovery(false);
          if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext())
            return Promise.reject(error);

          if (token) {
            setRequestAuthorizationHeader(originalRequest, token);
            return await axios(originalRequest);
          }

          redirectToLoginOnce();
          return Promise.reject(error);
        } catch (refreshError) {
          /** A rejected refresh (stale/invalid session → 401/403) must route to
           *  login just like an empty-token refresh, otherwise the original 401
           *  surfaces to the caller (e.g. the share fork button) with no redirect. */
          if (
            !isTransientAuthError(refreshError) &&
            isAuthAttemptCurrent(attempt) &&
            canRefreshAuthContext()
          )
            redirectToLoginOnce();
          return Promise.reject(
            isAuthAttemptCurrent(attempt) && canRefreshAuthContext() ? refreshError : error,
          );
        }
      }

      return Promise.reject(error);
    },
  );
  browserWindow.__librechatAuthInterceptors = {
    request: requestInterceptor,
    response: responseInterceptor,
  };
}

export default {
  get: _get,
  getResponse: _getResponse,
  post: _post,
  postMultiPart: _postMultiPart,
  postTTS: _postTTS,
  put: _put,
  delete: _delete,
  deleteWithOptions: _deleteWithOptions,
  patch: _patch,
  authenticatedFetch: _authenticatedFetch,
  refreshToken,
  dispatchTokenUpdatedEvent,
};
