import {
  useRef,
  useMemo,
  useState,
  useEffect,
  useContext,
  useCallback,
  createContext,
} from 'react';
import { debounce } from 'lodash';
import { Button, Spinner } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilState, useSetRecoilState } from 'recoil';
import { useNavigate } from 'react-router-dom';
import {
  apiBaseUrl,
  SystemRoles,
  setTokenHeader,
  isSystemRoleName,
  buildLoginRedirectUrl,
  isTransientAuthError,
  QueryKeys,
} from 'librechat-data-provider';
import type * as t from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  useGetRole,
  useGetUserQuery,
  useLoginUserMutation,
  useLogoutUserMutation,
  useRefreshTokenMutation,
} from '~/data-provider';
import { TAuthConfig, TUserContext, TAuthContext, TResError } from '~/common';
import { isSafeRedirect, getPostLoginRedirect } from '~/utils';
import useTimeout from './useTimeout';
import useLocalize from './useLocalize';
import store from '~/store';
import {
  canRefreshAuthContext,
  captureAuthAttempt,
  isAuthAttemptCurrent,
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
  captureLeafInitialization,
  getLeafSessionState,
  canInitializeLeafSession,
  beginAuthAttempt,
} from '~/data-provider/Leaf/session';
import { restoreLeafStartup } from '~/data-provider/Leaf/startup';
import { leafContextKey } from '~/data-provider/Leaf/hooks';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';

type AuthContextValue = TAuthContext & {
  recoveryFailed: boolean;
  retryRecovery: () => void;
  roleLoadFailed: boolean;
  retryRoles: () => void;
};

const AuthContext = (import.meta.hot?.data?.__AuthContext ??
  createContext<AuthContextValue | undefined>(undefined)) as React.Context<
  AuthContextValue | undefined
>;
if (import.meta.hot) {
  import.meta.hot.data.__AuthContext = AuthContext;
}

function isLoginRoute(): boolean {
  const baseUrl = apiBaseUrl();
  const pathname = window.location.pathname;
  const path =
    baseUrl && (pathname === baseUrl || pathname.startsWith(baseUrl + '/'))
      ? pathname.slice(baseUrl.length)
      : pathname;
  return path === '/login' || path.startsWith('/login/');
}

const AuthContextProvider = ({
  authConfig,
  children,
}: {
  authConfig?: TAuthConfig;
  children: ReactNode;
}) => {
  const isExternalRedirectRef = useRef(false);
  const localize = useLocalize();
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const recoveryPaused = useRef(false);
  const queryClient = useQueryClient();
  const [user, setUser] = useRecoilState(store.user);
  const logoutRedirectRef = useRef<string | undefined>(undefined);
  const [token, setToken] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);

  const userRoleName = user?.role ?? '';
  const hasUserRole = typeof user?.role === 'string' && user.role.trim().length > 0;
  const isCustomRole = isAuthenticated && hasUserRole && !isSystemRoleName(userRoleName);

  const userRoleQuery = useGetRole(SystemRoles.USER, {
    enabled: isAuthenticated && hasUserRole,
  });
  const adminRoleQuery = useGetRole(SystemRoles.ADMIN, {
    enabled: !!(isAuthenticated && user?.role === SystemRoles.ADMIN),
  });
  const customRoleQuery = useGetRole(isCustomRole ? userRoleName : '_', {
    enabled: isCustomRole,
  });
  const userRole = userRoleQuery.data ?? null;
  const adminRole = adminRoleQuery.data ?? null;
  const customRole = customRoleQuery.data ?? null;
  const roleLoadFailed =
    (isAuthenticated && !hasUserRole) ||
    userRoleQuery.isError ||
    (user?.role === SystemRoles.ADMIN && adminRoleQuery.isError) ||
    (isCustomRole && customRoleQuery.isError);

  const navigate = useNavigate();

  const publishUserContext = useMemo(
    () =>
      debounce(
        (
          userContext: TUserContext,
          attempt: number,
          session?: LeafSessionLifetime,
          refreshLocation?: string,
          allowUninitializedLeafAuth = false,
        ) => {
          const canPublishUninitializedLeafAuth =
            allowUninitializedLeafAuth &&
            session != null &&
            getLeafSessionState() === 'uninitialized' &&
            canInitializeLeafSession(session.generation);
          if (
            !isAuthAttemptCurrent(attempt) ||
            (session && !isLeafSessionCurrent(session) && !canPublishUninitializedLeafAuth)
          )
            return;
          const { token, isAuthenticated, user, redirect } = userContext;
          setUser(user);
          setToken(token);
          setTokenHeader(token);
          setIsAuthenticated(isAuthenticated);
          if (isAuthenticated) {
            setQueriesEnabled(true);
          }

          // Refresh publishes credentials, not route ownership; a newer navigation wins.
          if (refreshLocation != null && window.location.href !== refreshLocation) return;

          const postLoginRedirect =
            isAuthenticated && isLoginRoute()
              ? getPostLoginRedirect(new URLSearchParams(window.location.search))
              : null;

          const logoutRedirect = logoutRedirectRef.current;
          logoutRedirectRef.current = undefined;

          const validatedRedirect = redirect && isSafeRedirect(redirect) ? redirect : null;
          const contextRedirect =
            !isAuthenticated && redirect === '/login' ? '/login' : validatedRedirect;
          const finalRedirect = logoutRedirect ?? postLoginRedirect ?? contextRedirect;

          if (finalRedirect == null) {
            return;
          }

          navigate(finalRedirect, { replace: true });
        },
        50,
      ),
    [navigate, setUser, setQueriesEnabled],
  );
  const setUserContext = useCallback(
    (
      userContext: TUserContext,
      attempt = captureAuthAttempt(),
      refreshLocation?: string,
      allowUninitializedLeafAuth = false,
    ) => {
      if (!isAuthAttemptCurrent(attempt)) return;
      const session =
        userContext.isAuthenticated && userContext.user?.provider === 'leaf'
          ? captureLeafSession(userContext.user.id)
          : undefined;
      const canPublishUninitializedLeafAuth =
        allowUninitializedLeafAuth &&
        session != null &&
        getLeafSessionState() === 'uninitialized' &&
        canInitializeLeafSession(session.generation);
      if (session && !isLeafSessionCurrent(session) && !canPublishUninitializedLeafAuth) return;
      publishUserContext(
        userContext,
        attempt,
        session,
        refreshLocation,
        allowUninitializedLeafAuth,
      );
      if (canPublishUninitializedLeafAuth) publishUserContext.flush();
    },
    [publishUserContext],
  );
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() => publishUserContext.cancel());
    return () => {
      unsubscribe();
      publishUserContext.cancel();
    };
  }, [publishUserContext]);
  const errorAttempt = useRef(captureAuthAttempt());
  const scheduleError = useTimeout({
    callback: (error) => {
      if (isAuthAttemptCurrent(errorAttempt.current)) setError(error as string | undefined);
    },
  });
  const scheduleErrorRef = useRef(scheduleError);
  scheduleErrorRef.current = scheduleError;
  const doSetError = useCallback((error?: string) => {
    errorAttempt.current = captureAuthAttempt();
    scheduleErrorRef.current(error);
  }, []);

  const loginUser = useLoginUserMutation({
    onSuccess: (data: t.TLoginResponse) => {
      const { user, token, twoFAPending, tempToken } = data;
      if (twoFAPending) {
        navigate(`/login/2fa?tempToken=${tempToken}`, { replace: true });
        return;
      }
      setError(undefined);
      recoveryPaused.current = false;
      setRecoveryFailed(false);
      setUserContext({ token, isAuthenticated: true, user, redirect: '/c/new' });
    },
    onError: (error: TResError | unknown) => {
      const resError = error as TResError;
      const errorCode = resError.response?.data?.error_code;
      doSetError(typeof errorCode === 'string' ? errorCode : resError.message);
      // Preserve a valid redirect_to across login failures so the deep link survives retries.
      // Cannot use buildLoginRedirectUrl() here — it reads the current pathname (already /login)
      // and would return plain /login, dropping the redirect_to destination.
      const redirectTo = new URLSearchParams(window.location.search).get('redirect_to');
      const loginPath =
        redirectTo && isSafeRedirect(redirectTo)
          ? `/login?redirect_to=${encodeURIComponent(redirectTo)}`
          : '/login';
      navigate(loginPath, { replace: true });
    },
  });
  const logoutUser = useLogoutUserMutation({
    onSuccess: (data) => {
      if (data.redirect) {
        /** data.redirect is the IdP's end_session_endpoint URL — an absolute URL generated
         * server-side from trusted IdP metadata (not user input), so isSafeRedirect is bypassed.
         * setUserContext is debounced (50ms) and won't fire before page unload, so clear the
         * axios Authorization header synchronously to prevent in-flight requests. */
        isExternalRedirectRef.current = true;
        setTokenHeader(undefined);
        window.location.replace(data.redirect);
        return;
      }
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
    onError: (error) => {
      doSetError((error as Error).message);
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
  });
  const refreshToken = useRefreshTokenMutation({
    retry: (count, failure) => count < 2 && isTransientAuthError(failure),
    retryDelay: (count) => Math.min(1000 * 2 ** count, 4000),
  });

  const logout = useCallback(
    (redirect?: string) => {
      if (redirect) {
        logoutRedirectRef.current = redirect;
      }
      logoutUser.mutate(undefined);
    },
    [logoutUser],
  );

  const userQuery = useGetUserQuery({ enabled: !!(token ?? '') });

  const login = useCallback((data: t.TLoginUser) => loginUser.mutate(data), [loginUser]);

  const silentRefresh = useCallback((recoverRole = false) => {
    if (recoveryPaused.current) return;
    if (authConfig?.test === true) {
      console.log('Test mode. Skipping silent refresh.');
      return;
    }
    if (isExternalRedirectRef.current || !canRefreshAuthContext()) {
      return;
    }
    const attempt = captureAuthAttempt();
    const initialization = captureLeafInitialization();
    if (recoverRole) void queryClient.cancelQueries([QueryKeys.user], { exact: true });
    setRecoveryFailed(false);
    refreshToken.mutate(undefined, {
      onSuccess: async (data: t.TRefreshTokenResponse | undefined) => {
        if (
          isExternalRedirectRef.current ||
          !isAuthAttemptCurrent(attempt) ||
          !canRefreshAuthContext()
        ) {
          return;
        }
        const { user, token = '' } = data ?? {};
        if (token) {
          const leafNeedsStartup =
            user?.provider === 'leaf' && getLeafSessionState() === 'uninitialized';
          if (
            user?.provider === 'leaf' &&
            !leafNeedsStartup &&
            !isLeafSessionCurrent(captureLeafSession(user.id))
          ) {
            navigate(buildLoginRedirectUrl(), { replace: true });
            return;
          }
          if (recoverRole && user) queryClient.setQueryData([QueryKeys.user], user);
          setUserContext(
            { user, token, isAuthenticated: true },
            attempt,
            window.location.href,
            leafNeedsStartup,
          );
          if (leafNeedsStartup) {
            try {
              const snapshot = await restoreLeafStartup(user.id, token, initialization, attempt);
              if (!isAuthAttemptCurrent(attempt)) return;
              queryClient.setQueryData(leafContextKey(user.id), { ...snapshot, source: 'server' });
            } catch {
              if (isAuthAttemptCurrent(attempt)) {
                recoveryPaused.current = true;
                setRecoveryFailed(true);
              }
              return;
            }
          }
          return;
        }
        console.log('Token is not present. User is not authenticated.');
        if (authConfig?.test === true) {
          return;
        }
        navigate(buildLoginRedirectUrl());
      },
      onError: (error) => {
        if (
          isExternalRedirectRef.current ||
          !isAuthAttemptCurrent(attempt) ||
          !canRefreshAuthContext()
        ) {
          return;
        }
        console.log('refreshToken mutation error:', error);
        if (authConfig?.test === true) {
          return;
        }
        if (isTransientAuthError(error)) {
          recoveryPaused.current = true;
          setError(error instanceof Error ? error.message : 'AUTH_REFRESH_FAILED');
          setRecoveryFailed(true);
          return;
        }
        navigate(buildLoginRedirectUrl());
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are stable at mount; adding refreshToken causes infinite re-fire
  }, []);

  const retryRoles = useCallback(() => {
    if (isAuthenticated && !hasUserRole) {
      recoveryPaused.current = false;
      silentRefresh(true);
      return;
    }
    void queryClient.invalidateQueries([QueryKeys.roles]);
  }, [isAuthenticated, hasUserRole, silentRefresh, queryClient]);

  const retryRecovery = useCallback(() => {
    recoveryPaused.current = false;
    silentRefresh();
  }, [silentRefresh]);

  useEffect(() => {
    if (isExternalRedirectRef.current) {
      return;
    }
    if (userQuery.isError && token && !isTransientAuthError(userQuery.error)) {
      const destination = buildLoginRedirectUrl();
      beginAuthAttempt('logout');
      recoveryPaused.current = true;
      publishUserContext.cancel();
      setTokenHeader(undefined);
      setToken(undefined);
      setIsAuthenticated(false);
      setUser(undefined);
      setQueriesEnabled(false);
      setError((userQuery.error as Error).message);
      queryClient.removeQueries();
      navigate(destination, { replace: true });
      return;
    }
    if (userQuery.data && token && !userQuery.isError) {
      setUser(userQuery.data);
    } else if (userQuery.isError && token) {
      doSetError((userQuery.error as Error).message);
    }
    if (error != null && error && isAuthenticated) {
      doSetError(undefined);
    }
    if (token == null || !token || !isAuthenticated) {
      silentRefresh();
    }
  }, [
    token,
    isAuthenticated,
    userQuery.data,
    userQuery.isError,
    userQuery.error,
    error,
    setUser,
    navigate,
    silentRefresh,
    setUserContext,
    doSetError,
    publishUserContext,
    queryClient,
    setQueriesEnabled,
  ]);

  useEffect(() => {
    const handleTokenUpdate = (event: CustomEvent<string>) => {
      if (!canRefreshAuthContext()) return;
      if (!user || (user.provider === 'leaf' && !isLeafSessionCurrent(captureLeafSession(user.id))))
        return;
      console.log('tokenUpdated event received event');
      setUserContext({
        token: event.detail,
        isAuthenticated: true,
        user: user,
      });
    };

    window.addEventListener('tokenUpdated', handleTokenUpdate as EventListener);

    return () => {
      window.removeEventListener('tokenUpdated', handleTokenUpdate as EventListener);
    };
  }, [setUserContext, user]);

  const memoedValue = useMemo(
    () => ({
      user,
      token,
      error,
      isLoginPending: loginUser.isLoading,
      login,
      logout,
      setError,
      roles: {
        [SystemRoles.USER]: userRole,
        [SystemRoles.ADMIN]: adminRole,
        ...(isCustomRole && customRole ? { [userRoleName]: customRole } : {}),
      },
      isAuthenticated,
      recoveryFailed,
      retryRecovery,
      roleLoadFailed,
      retryRoles,
    }),

    [
      user,
      error,
      isAuthenticated,
      token,
      loginUser.isLoading,
      userRole,
      adminRole,
      isCustomRole,
      userRoleName,
      customRole,
      login,
      logout,
      recoveryFailed,
      retryRecovery,
      roleLoadFailed,
      retryRoles,
    ],
  );

  let content: ReactNode = null;
  if (recoveryFailed && (!isAuthenticated || user?.provider === 'leaf')) {
    content = (
      <div
        role="alert"
        className={
          isAuthenticated
            ? 'fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-md border border-border-medium bg-surface-primary p-3 text-text-primary shadow-lg'
            : 'p-4 text-text-primary'
        }
      >
        <p>{localize('com_ui_leaf_context_failed')}</p>
        {isAuthenticated && getLeafSessionState() === 'locked' ? (
          <Button variant="outline" onClick={() => logout('/login')}>
            {localize('com_ui_leaf_sign_in_again')}
          </Button>
        ) : (
          (!isAuthenticated || getLeafSessionState() === 'uninitialized') && (
            <Button variant="outline" onClick={retryRecovery}>
              {localize('com_ui_leaf_retry')}
            </Button>
          )
        )}
      </div>
    );
  }
  return (
    <AuthContext.Provider value={memoedValue}>
      {children}
      {(isLoginRoute() || (isAuthenticated && user?.provider === 'leaf')) && content}
    </AuthContext.Provider>
  );
};

const useAuthContext = () => {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error('useAuthContext should be used inside AuthProvider');
  }

  return context;
};

function AuthPending() {
  const { recoveryFailed, retryRecovery } = useAuthContext();
  const localize = useLocalize();
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-3 p-4 text-text-primary"
      role={recoveryFailed ? 'alert' : 'status'}
      aria-live="polite"
    >
      {!recoveryFailed && <Spinner />}
      <p>{localize(recoveryFailed ? 'com_agents_error_generic' : 'com_ui_loading')}</p>
      {recoveryFailed && (
        <Button variant="outline" onClick={retryRecovery}>
          {localize('com_ui_leaf_retry')}
        </Button>
      )}
    </div>
  );
}

export { AuthContextProvider, useAuthContext, AuthContext, AuthPending };
