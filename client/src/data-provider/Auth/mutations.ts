import { useResetRecoilState, useSetRecoilState } from 'recoil';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys, dataService, request } from 'librechat-data-provider';
import type { UseMutationOptions, UseMutationResult } from '@tanstack/react-query';
import type * as t from 'librechat-data-provider';
import {
  beginAuthAttempt,
  beginLeafSession,
  finishAuthAttempt,
  isAuthAttemptCurrent,
} from '~/data-provider/Leaf/session';
import useClearStates from '~/hooks/Config/useClearStates';
import { clearAllConversationStorage } from '~/utils';
import store from '~/store';

type AuthAttemptContext = { attempt: number; callerContext: unknown };
type AuthAttemptMutationOptions<Response, Request> = Omit<
  t.MutationOptions<Response, Request, unknown, unknown, unknown>,
  'onMutate' | 'onSuccess' | 'onError' | 'onSettled'
> & {
  onMutate?: (variables: Request, attempt: number) => unknown | Promise<unknown>;
  onSuccess?: (data: Response, variables: Request, context?: unknown, attempt?: number) => void;
  onError?: (
    error: unknown,
    variables: Request,
    context?: unknown,
    snapshot?: unknown,
    attempt?: number,
  ) => void;
  onSettled?: (
    data: Response | undefined,
    error: unknown | null,
    variables: Request,
    context?: unknown,
    attempt?: number,
  ) => void;
};

/* login/logout */
export const useLogoutUserMutation = (
  options?: AuthAttemptMutationOptions<t.TLogoutResponse, undefined>,
): UseMutationResult<t.TLogoutResponse, unknown, undefined, unknown> => {
  const queryClient = useQueryClient();
  const clearStates = useClearStates();
  const resetDefaultPreset = useResetRecoilState(store.defaultPreset);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);

  return useMutation<t.TLogoutResponse, unknown, undefined, AuthAttemptContext>(
    [MutationKeys.logoutUser],
    {
      mutationFn: () => dataService.logout(),
      ...(options || {}),
      onMutate: async (vars) => {
        const attempt = beginAuthAttempt('logout');
        setQueriesEnabled(false);
        resetDefaultPreset();
        clearStates();
        queryClient.removeQueries();
        const callerContext = await options?.onMutate?.(vars, attempt);
        return { attempt, callerContext };
      },
      onSuccess: (data, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        setQueriesEnabled(false);
        resetDefaultPreset();
        clearStates();
        queryClient.removeQueries();
        options?.onSuccess?.(data, vars, context.callerContext, context.attempt);
      },
      onError: (error, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        options?.onError?.(error, vars, context.callerContext, undefined, context.attempt);
      },
      onSettled: (data, error, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        options?.onSettled?.(data, error, vars, context.callerContext, context.attempt);
      },
    },
  );
};

export const useLoginUserMutation = (
  options?: AuthAttemptMutationOptions<t.TLoginResponse, t.TLoginUser>,
): UseMutationResult<t.TLoginResponse, unknown, t.TLoginUser, unknown> => {
  const queryClient = useQueryClient();
  const clearStates = useClearStates();
  const resetDefaultPreset = useResetRecoilState(store.defaultPreset);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);
  return useMutation<t.TLoginResponse, unknown, t.TLoginUser, AuthAttemptContext>(
    [MutationKeys.loginUser],
    {
      mutationFn: (payload: t.TLoginUser) => dataService.login(payload),
      ...(options || {}),
      onMutate: async (vars) => {
        const attempt = beginAuthAttempt('login');
        setQueriesEnabled(false);
        resetDefaultPreset();
        clearStates();
        queryClient.removeQueries();
        const callerContext = await options?.onMutate?.(vars, attempt);
        return { attempt, callerContext };
      },
      // Queries re-enabled in setUserContext (AuthContext) after setTokenHeader runs
      onSuccess: (response, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        if (
          !response.twoFAPending &&
          response.user?.provider === 'leaf' &&
          typeof response.user.id === 'string' &&
          response.user.id.trim() &&
          typeof response.token === 'string' &&
          response.token.trim()
        )
          beginLeafSession(response.user.id, context.attempt);
        finishAuthAttempt(context.attempt);
        options?.onSuccess?.(response, vars, context.callerContext, context.attempt);
      },
      onError: (error, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        finishAuthAttempt(context.attempt);
        setQueriesEnabled(true);
        options?.onError?.(error, vars, context.callerContext, undefined, context.attempt);
      },
      onSettled: (data, error, vars, context) => {
        if (!context || !isAuthAttemptCurrent(context.attempt)) return;
        options?.onSettled?.(data, error, vars, context.callerContext, context.attempt);
      },
    },
  );
};

export const useRefreshTokenMutation = (
  options?: t.MutationOptions<t.TRefreshTokenResponse | undefined, undefined, unknown, unknown> &
    Pick<
      UseMutationOptions<t.TRefreshTokenResponse | undefined, unknown, undefined, void>,
      'retry' | 'retryDelay'
    >,
): UseMutationResult<t.TRefreshTokenResponse | undefined, unknown, undefined, unknown> => {
  return useMutation([MutationKeys.refreshToken], {
    mutationFn: () => request.refreshToken(),
    ...(options || {}),
    onMutate: (vars) => {
      options?.onMutate?.(vars);
    },
  });
};

/* User */
export const useDeleteUserMutation = (
  options?: t.MutationOptions<unknown, t.TDeleteUserRequest | undefined>,
): UseMutationResult<unknown, unknown, t.TDeleteUserRequest | undefined, unknown> => {
  const queryClient = useQueryClient();
  const clearStates = useClearStates();
  const resetDefaultPreset = useResetRecoilState(store.defaultPreset);

  return useMutation([MutationKeys.deleteUser], {
    mutationFn: (payload?: t.TDeleteUserRequest) => dataService.deleteUser(payload),
    ...(options || {}),
    onSuccess: (...args) => {
      resetDefaultPreset();
      clearStates();
      clearAllConversationStorage();
      queryClient.removeQueries();
      options?.onSuccess?.(...args);
    },
  });
};

export const useUpdateUserPreferencesMutation = (
  options?: UseMutationOptions<
    t.TUpdateUserPreferencesResponse,
    Error,
    t.TUpdateUserPreferencesRequest
  >,
): UseMutationResult<
  t.TUpdateUserPreferencesResponse,
  Error,
  t.TUpdateUserPreferencesRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation<t.TUpdateUserPreferencesResponse, Error, t.TUpdateUserPreferencesRequest>(
    [MutationKeys.updateUserPreferences],
    (preferences: t.TUpdateUserPreferencesRequest) =>
      dataService.updateUserPreferences(preferences),
    {
      ...options,
      onSuccess: (data, ...args) => {
        queryClient.setQueryData<t.TUser>([QueryKeys.user], (user) =>
          user
            ? {
                ...user,
                personalization: {
                  ...user.personalization,
                  ...data.preferences,
                },
              }
            : user,
        );
        options?.onSuccess?.(data, ...args);
      },
    },
  );
};

export const useRequestEmailChangeMutation = (
  options?: t.MutationOptions<t.TEmailChangeResponse, t.TRequestEmailChange>,
): UseMutationResult<t.TEmailChangeResponse, unknown, t.TRequestEmailChange, unknown> => {
  return useMutation({
    mutationFn: (payload: t.TRequestEmailChange) => dataService.requestEmailChange(payload),
    ...(options ?? {}),
  });
};

export const useConfirmEmailChangeMutation = (
  options?: t.MutationOptions<t.TEmailChangeResponse, t.TConfirmEmailChange>,
): UseMutationResult<t.TEmailChangeResponse, unknown, t.TConfirmEmailChange, unknown> => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: t.TConfirmEmailChange) => dataService.confirmEmailChange(payload),
    ...(options ?? {}),
    onSuccess: (...args) => {
      queryClient.invalidateQueries([QueryKeys.user]);
      options?.onSuccess?.(...args);
    },
  });
};

export const useEnableTwoFactorMutation = (): UseMutationResult<
  t.TEnable2FAResponse,
  unknown,
  t.TEnable2FARequest | undefined,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation((payload?: t.TEnable2FARequest) => dataService.enableTwoFactor(payload), {
    onSuccess: (data) => {
      queryClient.setQueryData([QueryKeys.user, '2fa'], data);
    },
  });
};

export const useVerifyTwoFactorMutation = (): UseMutationResult<
  t.TVerify2FAResponse,
  unknown,
  t.TVerify2FARequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation((payload: t.TVerify2FARequest) => dataService.verifyTwoFactor(payload), {
    onSuccess: (data) => {
      queryClient.setQueryData([QueryKeys.user, '2fa'], data);
    },
  });
};

export const useConfirmTwoFactorMutation = (): UseMutationResult<
  t.TVerify2FAResponse,
  unknown,
  t.TVerify2FARequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation((payload: t.TVerify2FARequest) => dataService.confirmTwoFactor(payload), {
    onSuccess: (data) => {
      queryClient.setQueryData([QueryKeys.user, '2fa'], data);
    },
  });
};

export const useDisableTwoFactorMutation = (): UseMutationResult<
  t.TDisable2FAResponse,
  unknown,
  t.TDisable2FARequest | undefined,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation((payload?: t.TDisable2FARequest) => dataService.disableTwoFactor(payload), {
    onSuccess: () => {
      queryClient.setQueryData([QueryKeys.user, '2fa'], null);
    },
  });
};

export const useRegenerateBackupCodesMutation = (): UseMutationResult<
  t.TRegenerateBackupCodesResponse,
  unknown,
  t.TRegenerateBackupCodesRequest | undefined,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation(
    (payload?: t.TRegenerateBackupCodesRequest) => dataService.regenerateBackupCodes(payload),
    {
      onSuccess: (data) => {
        queryClient.setQueryData([QueryKeys.user, '2fa', 'backup'], data);
      },
    },
  );
};

export const useVerifyTwoFactorTempMutation = (
  options?: t.MutationOptions<t.TVerify2FATempResponse, t.TVerify2FATempRequest, unknown, unknown>,
): UseMutationResult<t.TVerify2FATempResponse, unknown, t.TVerify2FATempRequest, unknown> => {
  const queryClient = useQueryClient();
  return useMutation(
    (payload: t.TVerify2FATempRequest) => dataService.verifyTwoFactorTemp(payload),
    {
      ...(options || {}),
      onSuccess: (data, ...args) => {
        queryClient.setQueryData([QueryKeys.user, '2fa'], data);
        options?.onSuccess?.(data, ...args);
      },
    },
  );
};

/* passkeys */
export const useRegisterPasskeyMutation = (): UseMutationResult<
  t.TPasskeyResponse,
  unknown,
  t.TVerifyPasskeyRegistrationRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation(
    [MutationKeys.registerPasskey],
    (payload: t.TVerifyPasskeyRegistrationRequest) =>
      dataService.verifyPasskeyRegistration(payload),
    {
      onSuccess: () => {
        queryClient.invalidateQueries([QueryKeys.passkeys]);
      },
    },
  );
};

export const useRenamePasskeyMutation = (): UseMutationResult<
  t.TPasskeyResponse,
  unknown,
  t.TRenamePasskeyRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation(
    [MutationKeys.renamePasskey],
    (payload: t.TRenamePasskeyRequest) => dataService.renamePasskey(payload),
    {
      onSuccess: () => {
        queryClient.invalidateQueries([QueryKeys.passkeys]);
      },
    },
  );
};

export const useDeletePasskeyMutation = (): UseMutationResult<
  { message: string },
  unknown,
  t.TDeletePasskeyRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation(
    [MutationKeys.deletePasskey],
    (payload: t.TDeletePasskeyRequest) => dataService.deletePasskey(payload),
    {
      onSuccess: () => {
        queryClient.invalidateQueries([QueryKeys.passkeys]);
      },
    },
  );
};
export const useEnableTwoFactorSetupMutation = (): UseMutationResult<
  t.TEnable2FAResponse,
  unknown,
  t.TEnable2FASetupRequest,
  unknown
> => useMutation((payload: t.TEnable2FASetupRequest) => dataService.enableTwoFactorSetup(payload));

export const useConfirmTwoFactorSetupMutation = (): UseMutationResult<
  t.TConfirm2FASetupResponse,
  unknown,
  t.TConfirm2FASetupRequest,
  unknown
> =>
  useMutation((payload: t.TConfirm2FASetupRequest) => dataService.confirmTwoFactorSetup(payload));

export const useAcknowledgeTwoFactorSetupMutation = (): UseMutationResult<
  t.TAcknowledge2FASetupResponse,
  unknown,
  t.TAcknowledge2FASetupRequest,
  unknown
> =>
  useMutation((payload: t.TAcknowledge2FASetupRequest) =>
    dataService.acknowledgeTwoFactorSetup(payload),
  );

export const useFinalizeTwoFactorSetupMutation = (): UseMutationResult<
  t.TFinalize2FASetupResponse,
  unknown,
  t.TFinalize2FASetupRequest,
  unknown
> =>
  useMutation((payload: t.TFinalize2FASetupRequest) => dataService.finalizeTwoFactorSetup(payload));
