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
import { getDefaultStore } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { Button, Spinner } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilState, useSetRecoilState } from 'recoil';
import {
  apiBaseUrl,
  ErrorTypes,
  SystemRoles,
  setTokenHeader,
  isSystemRoleName,
  buildLoginRedirectUrl,
  isTransientAuthError,
  QueryKeys,
  dataService,
  clearTwoFactorSetupToken,
  persistTwoFactorSetupToken,
  TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE,
} from 'librechat-data-provider';
import type * as t from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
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
  beginLeafSession,
  finishAuthAttempt,
} from '~/data-provider/Leaf/session';
import {
  clearTTSCache,
  isSafeRedirect,
  setTTSCacheOwner,
  getPostLoginRedirect,
  getDefaultChatDestination,
  clearPostLoginRedirect,
  persistRedirectToSession,
  clearComposerDraftStorage,
  clearRetainedFileDeletions,
  openFileDeletionRetention,
  isRequiredTwoFactorSetupRoute,
} from '~/utils';
import {
  useGetRole,
  useGetUserQuery,
  endPullRequestSession,
  useLoginUserMutation,
  setPullRequestSessionOwner,
  useLogoutUserMutation,
  useRefreshTokenMutation,
} from '~/data-provider';
import { resetChatFilterSessionAtom } from '~/components/Conversations/chatFilters';
import { TAuthConfig, TUserContext, TAuthContext, TResError } from '~/common';
import { resetFacetsAtom } from '~/components/Conversations/facets';
import { restoreLeafStartup } from '~/data-provider/Leaf/startup';
import { leafContextKey } from '~/data-provider/Leaf/hooks';
import { favoritesAtom } from '~/store/favorites';
import { accessReadRequestId } from './accessReadDiagnostic';
import useLocalize from './useLocalize';
import useTimeout from './useTimeout';
import store from '~/store';

type AuthContextValue = TAuthContext & {
  recoveryFailed: boolean;
  retryRecovery: () => void;
  roleLoadFailed: boolean;
  roleLoadRequestId?: string;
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

/** Client state belonging to the session that is ending. Drafts go out with the retained
 * deletions rather than being left to the next sign-in: a social sign-in returns through the
 * silent refresh and never passes the login mutation that clears them, and the browser tab keeps
 * its identity across an in-app account switch, so the account on the way out is the only place
 * that reliably sees the transition. Both are cleared together so neither can be added to an exit
 * path the other was wired into. */
const endSessionClientState = (): void => {
  getDefaultStore().set(resetChatFilterSessionAtom);
  getDefaultStore().set(resetFacetsAtom);
  getDefaultStore().set(favoritesAtom, []);
  clearRetainedFileDeletions();
  clearComposerDraftStorage();
  endPullRequestSession();
  void clearTTSCache();
};
/** `document.prerendering` is not yet part of TypeScript's DOM types. */
const isPrerendering = (): boolean =>
  (document as Document & { prerendering?: boolean }).prerendering === true;
/**
 * Only recognized codes override the HTTP status used by the login error translation.
 */
const getLoginErrorText = (error: TResError): string | undefined => {
  const code = error?.response?.data?.code;
  return code === ErrorTypes.AUTH_CROSS_ORIGIN || code === TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE
    ? code
    : error?.message;
};

const AuthContextProvider = ({
  authConfig,
  children,
}: {
  authConfig?: TAuthConfig;
  children: ReactNode;
}) => {
  const isExternalRedirectRef = useRef(false);
  const handledUserErrorRef = useRef<unknown>(undefined);
  const localize = useLocalize();
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const recoveryPaused = useRef(false);
  const queryClient = useQueryClient();
  const prerenderRefreshDeferredRef = useRef(false);
  const [user, setUser] = useRecoilState(store.user);
  const sessionOwnerRef = useRef<string | undefined>(user?.id);
  const logoutRedirectRef = useRef<string | undefined>(undefined);
  const [token, setToken] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [roleRefreshAttempt, setRoleRefreshAttempt] = useState<number | null>(null);
  const [isAuthReady, setIsAuthReady] = useState<boolean>(authConfig?.test === true);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);

  const userRoleName = user?.role ?? '';
  const hasUserRole = typeof user?.role === 'string' && user.role.trim().length > 0;
  const isCustomRole = isAuthenticated && hasUserRole && !isSystemRoleName(userRoleName);

  const userRoleQuery = useGetRole(SystemRoles.USER, {
    enabled: isAuthenticated && hasUserRole,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const adminRoleQuery = useGetRole(SystemRoles.ADMIN, {
    enabled: !!(isAuthenticated && user?.role === SystemRoles.ADMIN),
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const customRoleQuery = useGetRole(isCustomRole ? userRoleName : '_', {
    enabled: isCustomRole,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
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
          const nextSessionOwner = isAuthenticated ? user?.id : undefined;
          const sessionChanged = sessionOwnerRef.current !== nextSessionOwner;
          if (sessionChanged) {
            handledUserErrorRef.current = undefined;
            if (sessionOwnerRef.current != null && nextSessionOwner != null) {
              // A previous account's in-flight user response must not publish into this session.
              void queryClient.cancelQueries([QueryKeys.user], { exact: true });
            }
            /** Query keys and persisted favorites are shared across accounts; retire them before
             * the new authorization header can be used by any follow-up request. Keep only the
             * exact user query that established this identity; nested user caches still retire. */
            queryClient.removeQueries({
              predicate: (query) =>
                !(
                  isAuthenticated &&
                  user != null &&
                  query.queryKey.length === 1 &&
                  query.queryKey[0] === QueryKeys.user
                ),
            });
            const cachedUser = queryClient.getQueryData<t.TUser>([QueryKeys.user]);
            if (isAuthenticated && user != null && cachedUser && cachedUser.id !== user.id) {
              queryClient.setQueryData([QueryKeys.user], user);
            }
            endSessionClientState();
            sessionOwnerRef.current = nextSessionOwner;
          }
          setUser(user);
          setToken(token);
          setTokenHeader(token);
          setIsAuthenticated(isAuthenticated);
          setIsAuthReady(true);
          if (isAuthenticated) {
            setQueriesEnabled(true);
            /** A different account signing in without a logout must not inherit cached audio. */
            setTTSCacheOwner(user?.id);
            setPullRequestSessionOwner(user?.id);
            /** A full-auth response supersedes any setup credential staged in this tab. */
            clearTwoFactorSetupToken();
            /** Reopen per-session cleanup retention only after the new identity is established. */
            openFileDeletionRetention();
          } else if (!sessionChanged) {
            endSessionClientState();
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
    [navigate, queryClient, setUser, setQueriesEnabled],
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

  const { mutate: loginMutate, isLoading: loginIsLoading } = useLoginUserMutation({
    onSuccess: (data: t.TLoginResponse) => {
      const { user, token, twoFAPending, twoFASetupRequired, tempToken } = data;
      /**
       * A sign-in supersedes whatever enrollment the tab was holding. An abandoned setup token
       * outlives the screen that staged it, so leaving it here would let the next visitor to the
       * setup route finish the previous user's enrollment and take the tab as them.
       */
      clearTwoFactorSetupToken();
      if (twoFASetupRequired) {
        if (!tempToken) {
          doSetError('com_auth_error_login_unknown');
          return;
        }
        const redirectTo = new URLSearchParams(window.location.search).get('redirect_to');
        if (redirectTo) {
          persistRedirectToSession(redirectTo);
        }
        persistTwoFactorSetupToken(tempToken ?? '');
        navigate('/login/2fa/setup', { replace: true });
        return;
      }
      if (twoFAPending) {
        if (!tempToken) {
          doSetError('com_auth_error_login_unknown');
          return;
        }
        navigate(`/login/2fa?tempToken=${tempToken}`, { replace: true });
        return;
      }
      if (!user || !token) {
        doSetError('com_auth_error_login_unknown');
        return;
      }
      setError(undefined);
      recoveryPaused.current = false;
      setRecoveryFailed(false);
      const redirect =
        getPostLoginRedirect(new URLSearchParams(window.location.search)) ??
        getDefaultChatDestination(user.provider);
      setUserContext({ token, isAuthenticated: true, user, redirect });
    },
    onError: (error: TResError | unknown) => {
      clearTwoFactorSetupToken();
      const resError = error as TResError;
      const errorCode = resError.response?.data?.error_code;
      doSetError(typeof errorCode === 'string' ? errorCode : getLoginErrorText(resError));
      // Preserve a valid redirect_to across login failures so the deep link survives retries.
      // Cannot use buildLoginRedirectUrl() here: it reads the current pathname (already /login)
      // and would return plain /login, dropping the redirect_to destination.
      const redirectTo = new URLSearchParams(window.location.search).get('redirect_to');
      const loginPath =
        redirectTo && isSafeRedirect(redirectTo)
          ? `/login?redirect_to=${encodeURIComponent(redirectTo)}`
          : '/login';
      navigate(loginPath, { replace: true });
    },
  });
  const { mutate: logoutMutate } = useLogoutUserMutation({
    onSuccess: (data) => {
      if (data.redirect) {
        /** data.redirect is the IdP's end_session_endpoint URL: an absolute URL generated
         * server-side from trusted IdP metadata (not user input), so isSafeRedirect is bypassed.
         * setUserContext is debounced (50ms) and won't fire before page unload, so clear the
         * axios Authorization header and deletion state synchronously to prevent in-flight requests. */
        isExternalRedirectRef.current = true;
        setTokenHeader(undefined);
        endSessionClientState();
        window.location.replace(data.redirect);
        return;
      }
      endSessionClientState();
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
    onError: (error) => {
      endSessionClientState();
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
      clearPostLoginRedirect();
      clearTwoFactorSetupToken();
      if (redirect) {
        logoutRedirectRef.current = redirect;
      }
      logoutMutate(undefined);
    },
    [logoutMutate],
  );

  const completeAuthentication = useCallback(
    (authenticatedToken: string, authenticatedUser: t.TUser) => {
      const redirect =
        getPostLoginRedirect(new URLSearchParams(window.location.search)) ??
        getDefaultChatDestination(authenticatedUser.provider);
      const attempt = beginAuthAttempt('login');
      if (authenticatedUser.provider === 'leaf') beginLeafSession(authenticatedUser.id, attempt);
      finishAuthAttempt(attempt);
      publishUserContext.cancel();
      /** The enrollment credential has done its job; do not leave it live in the tab. */
      clearTwoFactorSetupToken();
      void queryClient.cancelQueries([QueryKeys.user], { exact: true });
      if (sessionOwnerRef.current != null && sessionOwnerRef.current !== authenticatedUser.id) {
        queryClient.removeQueries({
          predicate: (query) =>
            !(query.queryKey.length === 1 && query.queryKey[0] === QueryKeys.user),
        });
        endSessionClientState();
      }
      queryClient.setQueryData([QueryKeys.user], authenticatedUser);
      sessionOwnerRef.current = authenticatedUser.id;
      setUser(authenticatedUser);
      setToken(authenticatedToken);
      setTokenHeader(authenticatedToken);
      setRoleRefreshAttempt(attempt);
      const finishRoleRefresh = () => {
        if (isAuthAttemptCurrent(attempt)) setRoleRefreshAttempt(null);
      };
      const roleNames = new Set([SystemRoles.USER, authenticatedUser.role].filter(Boolean));
      void queryClient
        .cancelQueries([QueryKeys.roles])
        .then(async () => {
          if (!isAuthAttemptCurrent(attempt)) return;
          await Promise.all(
            [...roleNames].map((roleName) =>
              queryClient.fetchQuery(
                [QueryKeys.roles, roleName],
                () => dataService.getRole(roleName),
                { staleTime: 0, retry: false },
              ),
            ),
          );
        })
        .then(finishRoleRefresh, finishRoleRefresh);
      setIsAuthenticated(true);
      setIsAuthReady(true);
      setQueriesEnabled(true);
      openFileDeletionRetention();
      setTTSCacheOwner(authenticatedUser.id);
      setPullRequestSessionOwner(authenticatedUser.id);
      navigate(redirect, { replace: true });
    },
    [navigate, publishUserContext, queryClient, setQueriesEnabled, setUser],
  );

  /**
   * The enrollment hand-off normally replaces the document, which discards the session it is
   * redirecting away from. Where session storage is blocked it has to keep the document instead,
   * so this provider stays mounted and that session survives: the user query stays enabled and
   * navigates to the login page the moment it fails, taking the user off the very screen the
   * server is demanding they complete. Land on the state a replaced document would have left, and
   * leave the setup token alone, since the in-memory mirror is then its only copy.
   */
  const clearAuthenticationForRedirect = useCallback(() => {
    endSessionClientState();
    setUser(undefined);
    setToken(undefined);
    setIsAuthenticated(false);
  }, [setUser]);

  const userQuery = useGetUserQuery({
    enabled: !!(token ?? ''),
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });

  const login = useCallback((data: t.TLoginUser) => loginMutate(data), [loginMutate]);

  const silentRefresh = useCallback((recoverRole = false) => {
    if (recoveryPaused.current) return;
    if (authConfig?.test === true) {
      return;
    }
    if (isExternalRedirectRef.current || !canRefreshAuthContext()) {
      return;
    }
    const attempt = captureAuthAttempt();
    const initialization = captureLeafInitialization();
    if (recoverRole) void queryClient.cancelQueries([QueryKeys.user], { exact: true });
    setRecoveryFailed(false);
    /** A prerendered page can be discarded without ever being shown. Refreshing from it rotates
     * the session for a page the user never sees, and the browser aborts the request mid-flight. */
    if (isPrerendering()) {
      if (!prerenderRefreshDeferredRef.current) {
        prerenderRefreshDeferredRef.current = true;
        document.addEventListener('prerenderingchange', () => silentRefresh(), { once: true });
      }
      return;
    }
    refreshToken.mutate(undefined, {
      onSuccess: async (data: t.TRefreshTokenResponse | undefined) => {
        if (
          isExternalRedirectRef.current ||
          !isAuthAttemptCurrent(attempt) ||
          !canRefreshAuthContext()
        ) {
          return;
        }
        const { user, token = '', twoFASetupRequired, tempToken } = data ?? {};
        if (twoFASetupRequired && tempToken) {
          persistTwoFactorSetupToken(tempToken);
          /**
           * Already on the setup route, reached by an enforcement redirect that parked the
           * destination in the query. Replacing the route again would drop that query, and the
           * route itself is not a safe redirect to bank, so enrollment would end at `/c/new`.
           */
          if (isRequiredTwoFactorSetupRoute()) {
            return;
          }
          const baseUrl = apiBaseUrl();
          const rawPath = window.location.pathname;
          const strippedPath =
            baseUrl && (rawPath === baseUrl || rawPath.startsWith(baseUrl + '/'))
              ? rawPath.slice(baseUrl.length) || '/'
              : rawPath;
          const currentUrl = `${strippedPath}${window.location.search}${window.location.hash}`;
          persistRedirectToSession(currentUrl);
          navigate('/login/2fa/setup', { replace: true });
          return;
        }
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
          const redirect = isLoginRoute() ? getDefaultChatDestination(user?.provider) : undefined;
          setUserContext(
            { user, token, isAuthenticated: true, redirect },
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
        endSessionClientState();
        setIsAuthReady(true);
        if (authConfig?.test === true) {
          return;
        }
        if (isRequiredTwoFactorSetupRoute()) {
          return;
        }
        if (authConfig?.optional !== true) {
          navigate(buildLoginRedirectUrl());
        }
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
          setIsAuthReady(true);
          return;
        }
        if (isTransientAuthError(error)) {
          recoveryPaused.current = true;
          setError(error instanceof Error ? error.message : 'AUTH_REFRESH_FAILED');
          setRecoveryFailed(true);
          return;
        }
        beginAuthAttempt('logout');
        recoveryPaused.current = true;
        publishUserContext.cancel();
        endSessionClientState();
        setTokenHeader(undefined);
        setToken(undefined);
        setIsAuthenticated(false);
        setUser(undefined);
        setQueriesEnabled(false);
        queryClient.removeQueries();
        setIsAuthReady(true);
        if (isRequiredTwoFactorSetupRoute()) {
          return;
        }
        if (authConfig?.optional !== true) {
          navigate(buildLoginRedirectUrl());
        }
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
    if (userQuery.isError) void queryClient.invalidateQueries([QueryKeys.user]);
    void queryClient.invalidateQueries([QueryKeys.roles]);
  }, [isAuthenticated, hasUserRole, silentRefresh, queryClient, userQuery.isError]);

  const retryRecovery = useCallback(() => {
    recoveryPaused.current = false;
    silentRefresh();
  }, [silentRefresh]);

  useEffect(() => {
    if (isExternalRedirectRef.current) {
      return;
    }
    if (userQuery.isError && token && !isTransientAuthError(userQuery.error)) {
      if (handledUserErrorRef.current === userQuery.error) {
        return;
      }
      handledUserErrorRef.current = userQuery.error;
      const destination = buildLoginRedirectUrl();
      beginAuthAttempt('logout');
      recoveryPaused.current = true;
      publishUserContext.cancel();
      endSessionClientState();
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
      handledUserErrorRef.current = undefined;
      setUser(userQuery.data);
    } else if (userQuery.isError && token && isTransientAuthError(userQuery.error)) {
      doSetError((userQuery.error as Error).message);
    } else if (userQuery.isError) {
      if (handledUserErrorRef.current === userQuery.error) {
        return;
      }
      handledUserErrorRef.current = userQuery.error;
      endSessionClientState();
      doSetError((userQuery.error as Error).message);
      setIsAuthReady(true);
      if (authConfig?.optional !== true) {
        navigate(buildLoginRedirectUrl(), { replace: true });
      }
    }
    if (error != null && error && isAuthenticated) {
      doSetError(undefined);
    }
    if (token == null || !token || !isAuthenticated) {
      silentRefresh();
    }
    /** `doSetError` is `useTimeout`'s inner closure, rebuilt every render, and this effect calls
     * `silentRefresh`: depending on it would re-fire the refresh mutation on every render. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  useEffect(() => {
    const handleAuthRedirect = (event: CustomEvent<{ inDocument?: boolean }>) => {
      if (event.detail?.inDocument !== true) {
        return;
      }
      clearAuthenticationForRedirect();
    };

    window.addEventListener('authRedirectStarted', handleAuthRedirect as EventListener);

    return () => {
      window.removeEventListener('authRedirectStarted', handleAuthRedirect as EventListener);
    };
  }, [clearAuthenticationForRedirect]);

  const roleLoadRequestId = accessReadRequestId([
    userQuery.error,
    userRoleQuery.error,
    adminRoleQuery.error,
    customRoleQuery.error,
  ]);
  const rolesUnavailable =
    roleLoadFailed ||
    userQuery.isError ||
    (roleRefreshAttempt !== null && isAuthAttemptCurrent(roleRefreshAttempt));
  const memoedValue = useMemo(
    () => ({
      user,
      token,
      error,
      isLoginPending: loginIsLoading,
      login,
      logout,
      completeAuthentication,
      setError,
      roles: {
        [SystemRoles.USER]: rolesUnavailable ? null : userRole,
        [SystemRoles.ADMIN]: rolesUnavailable ? null : adminRole,
        ...(!rolesUnavailable && isCustomRole && customRole ? { [userRoleName]: customRole } : {}),
      },
      isAuthenticated,
      recoveryFailed,
      retryRecovery,
      roleLoadFailed: roleLoadFailed || userQuery.isError,
      roleLoadRequestId,
      retryRoles,
      isAuthReady,
    }),

    [
      user,
      error,
      isAuthenticated,
      isAuthReady,
      token,
      loginIsLoading,
      userRole,
      adminRole,
      isCustomRole,
      userRoleName,
      customRole,
      login,
      logout,
      recoveryFailed,
      retryRecovery,
      rolesUnavailable,
      roleLoadFailed,
      roleLoadRequestId,
      userQuery.isError,
      retryRoles,
      completeAuthentication,
    ],
  );

  let content: ReactNode = null;
  if (recoveryFailed && (!isAuthenticated || user?.provider === 'leaf')) {
    content = (
      <div
        role="alert"
        className={
          isAuthenticated
            ? 'border-border-medium bg-surface-primary text-text-primary fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-md border p-3 shadow-lg'
            : 'text-text-primary p-4'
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
      className="text-text-primary flex min-h-screen flex-col items-center justify-center gap-3 p-4"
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
