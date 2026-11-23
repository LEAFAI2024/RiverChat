import axios, { isAxiosError, type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import type { LeafSessionLifetime } from './session';
import {
  captureActiveLeafSession,
  getLeafSessionState,
  isLeafSessionCurrent,
  lockActiveLeafSession,
} from './session';

const LEAF_SESSION_REQUEST = '__leafSessionLifetime';
type LeafTaggedRequest = InternalAxiosRequestConfig & {
  [LEAF_SESSION_REQUEST]?: LeafSessionLifetime;
};

type LeafInterceptorWindow = Window & { __librechatLeafRequestInterceptor?: number };
let leafProviderActive = false;

export function setLeafRequestProviderActive(active: boolean): void {
  leafProviderActive = active;
}

function isLeafReauthenticationRequired(
  error: unknown,
): error is AxiosError<{ error_code?: string }> {
  return isAxiosError(error) && error.response?.data?.error_code === 'AUTH_REAUTH_REQUIRED';
}

export function isLeafAuthTerminalError(error: unknown): boolean {
  return (
    isLeafReauthenticationRequired(error) ||
    (error instanceof Error && error.message === 'LEAF_SESSION_LOCKED')
  );
}

function requestPath(config: InternalAxiosRequestConfig): string {
  const url = config.url ?? '';
  const raw = config.baseURL
    ? `${config.baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`
    : url;
  try {
    return new URL(raw, window.location.origin).pathname.replace(/\/{2,}/g, '/');
  } catch {
    return raw.replace(/\/{2,}/g, '/');
  }
}

function isLeafSessionRequest(config: InternalAxiosRequestConfig): boolean {
  const path = requestPath(config);
  return /(?:^|\/)api\/(?:convos|messages|auth\/leaf)(?:\/|$)/.test(path);
}

function isLeafHistoryRequest(config: InternalAxiosRequestConfig): boolean {
  const path = requestPath(config);
  return /(?:^|\/)api\/(?:convos|messages)(?:\/|$)/.test(path);
}

/** Tag a Leaf API request with the Leaf session that was active when it started. */
export function captureLeafRequestLifetime(config: InternalAxiosRequestConfig): void {
  if (!isLeafSessionRequest(config)) return;
  const session = captureActiveLeafSession();
  if (session) (config as LeafTaggedRequest)[LEAF_SESSION_REQUEST] = session;
}

/** Stop shared history polling once the authenticated Leaf session is known to be locked. */
export function prepareLeafRequest(config: InternalAxiosRequestConfig): void {
  if (leafProviderActive && getLeafSessionState() === 'locked' && isLeafHistoryRequest(config)) {
    throw new Error('LEAF_SESSION_LOCKED');
  }
  captureLeafRequestLifetime(config);
}

/** Install once on the shared Axios instance so delayed responses retain their request lifetime. */
export function installLeafRequestLifetimeInterceptor(): void {
  if (typeof window === 'undefined') return;
  const target = window as LeafInterceptorWindow;
  if (target.__librechatLeafRequestInterceptor !== undefined) {
    axios.interceptors.request.eject(target.__librechatLeafRequestInterceptor);
  }
  target.__librechatLeafRequestInterceptor = axios.interceptors.request.use((config) => {
    prepareLeafRequest(config);
    return config;
  });
}

/** Lock only for a current-session auth rejection from a Leaf-scoped request. */
export function lockForLeafReauthenticationFailure(error: unknown): boolean {
  if (!isLeafReauthenticationRequired(error)) return false;
  const session = (error.config as LeafTaggedRequest | undefined)?.[LEAF_SESSION_REQUEST];
  if (!session || !isLeafSessionCurrent(session)) return false;
  lockActiveLeafSession();
  return true;
}
