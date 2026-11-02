import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  dataService,
  promptPermissionsSchema,
  skillPermissionsSchema,
  memoryPermissionsSchema,
  mcpServersPermissionsSchema,
  marketplacePermissionsSchema,
  peoplePickerPermissionsSchema,
  remoteAgentsPermissionsSchema,
} from 'librechat-data-provider';
import type {
  QueryObserverResult,
  UseMutationResult,
  UseQueryOptions,
} from '@tanstack/react-query';
import type * as t from 'librechat-data-provider';

export const useGetRole = (
  roleName: string,
  config?: UseQueryOptions<t.TRole>,
): QueryObserverResult<t.TRole> => {
  return useQuery<t.TRole>([QueryKeys.roles, roleName], () => dataService.getRole(roleName), {
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    retry: false,
    ...config,
  });
};

export const useGetAdminRoleById = (
  roleId: string,
  enabled: boolean,
): QueryObserverResult<{ role: t.AdminRole }> =>
  useQuery([QueryKeys.roles, 'by-id', roleId], () => dataService.getAdminRoleById(roleId), {
    enabled: enabled && !!roleId,
    refetchOnMount: true,
    retry: false,
  });

export const useListRoles = (
  config?: UseQueryOptions<t.ListRolesResponse>,
): QueryObserverResult<t.ListRolesResponse> => {
  return useQuery<t.ListRolesResponse>([QueryKeys.rolesList], () => dataService.listRoles(), {
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    retry: false,
    ...config,
  });
};

export const useGetAdminRoleMembersById = (
  roleId: string,
  limit = 100,
  offset = 0,
  config?: UseQueryOptions<t.AdminRoleMembersResponse>,
): QueryObserverResult<t.AdminRoleMembersResponse> =>
  useQuery<t.AdminRoleMembersResponse>(
    [QueryKeys.adminRoleMembers, roleId, limit, offset],
    () => dataService.getAdminRoleMembersById(roleId, limit, offset),
    { enabled: !!roleId, retry: false, ...config },
  );

export const useSearchAdminUsers = (
  query: string,
  config?: UseQueryOptions<t.AdminUserSearchResponse>,
): QueryObserverResult<t.AdminUserSearchResponse> =>
  useQuery<t.AdminUserSearchResponse>(
    [QueryKeys.adminUserSearch, query],
    () => dataService.searchAdminUsers(query),
    {
      enabled: query.trim().length >= 2,
      retry: false,
      ...config,
    },
  );

export const useUpdateAdminRoleMutation = () => {
  const queryClient = useQueryClient();
  return useMutation(
    ({ roleId, description }: { roleId: string; description: string }) =>
      dataService.updateAdminRoleById(roleId, { description }),
    {
      onSuccess: (_data, variables) => {
        void queryClient.invalidateQueries([QueryKeys.roles, 'by-id', variables.roleId]);
        void queryClient.invalidateQueries([QueryKeys.roles]);
        void queryClient.invalidateQueries([QueryKeys.rolesList]);
      },
    },
  );
};

export const useUpdateAdminRolePermissionsByIdMutation = () => {
  const queryClient = useQueryClient();
  return useMutation(
    ({
      roleId,
      permissions,
    }: {
      roleId: string;
      permissions: Record<string, Record<string, boolean>>;
    }) => dataService.updateAdminRolePermissionsById(roleId, permissions),
    {
      onSuccess: (_data, variables) => {
        void queryClient.invalidateQueries([QueryKeys.roles, 'by-id', variables.roleId]);
        void queryClient.invalidateQueries([QueryKeys.roles]);
        void queryClient.invalidateQueries([QueryKeys.rolesList]);
        void queryClient.invalidateQueries([QueryKeys.user]);
      },
    },
  );
};

export const useAddAdminRoleMemberByIdMutation = () => {
  const queryClient = useQueryClient();
  return useMutation(
    ({ roleId, userId }: { roleId: string; userId: string }) =>
      dataService.addAdminRoleMemberById(roleId, userId),
    {
      onSuccess: (_data, variables) => {
        void queryClient.invalidateQueries([QueryKeys.adminRoleMembers, variables.roleId]);
        void queryClient.invalidateQueries([QueryKeys.adminUserSearch]);
        void queryClient.invalidateQueries([QueryKeys.rolesList]);
        void queryClient.invalidateQueries([QueryKeys.user]);
      },
    },
  );
};

export const useRemoveAdminRoleMemberByIdMutation = () => {
  const queryClient = useQueryClient();
  return useMutation(
    ({ roleId, userId }: { roleId: string; userId: string }) =>
      dataService.removeAdminRoleMemberById(roleId, userId),
    {
      onSuccess: (_data, variables) => {
        void queryClient.invalidateQueries([QueryKeys.adminRoleMembers, variables.roleId]);
        void queryClient.invalidateQueries([QueryKeys.adminUserSearch]);
        void queryClient.invalidateQueries([QueryKeys.rolesList]);
        void queryClient.invalidateQueries([QueryKeys.user]);
      },
    },
  );
};

export const useUpdateNextcloudRolePermissionsMutation = (
  permissionType:
    | t.PermissionTypes.NEXTCLOUD_EMAIL
    | t.PermissionTypes.NEXTCLOUD_FILES
    | t.PermissionTypes.NEXTCLOUD_CALENDAR,
  options?: t.MutationOptions<
    { role: t.TRole },
    Omit<t.UpdateNextcloudRolePermissionsVars, 'permissionType'>,
    unknown,
    t.TError | undefined
  >,
): UseMutationResult<
  { role: t.TRole },
  t.TError | undefined,
  Omit<t.UpdateNextcloudRolePermissionsVars, 'permissionType'>,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      return dataService.updateNextcloudRolePermissions({ ...variables, permissionType });
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles]);
        queryClient.invalidateQueries([QueryKeys.rolesList]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update Nextcloud role permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdatePromptPermissionsMutation = (
  options?: t.UpdatePromptPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdatePromptPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      promptPermissionsSchema.partial().parse(variables.updates);
      return dataService.updatePromptPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update prompt permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateAgentPermissionsMutation = (
  options?: t.UpdateAgentPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateAgentPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      promptPermissionsSchema.partial().parse(variables.updates);
      return dataService.updateAgentPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess != null) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update prompt permissions:', error);
        }
        if (onError != null) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateSkillPermissionsMutation = (
  options?: t.UpdateSkillPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateSkillPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      skillPermissionsSchema.partial().parse(variables.updates);
      return dataService.updateSkillPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update skill permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateMemoryPermissionsMutation = (
  options?: t.UpdateMemoryPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateMemoryPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      memoryPermissionsSchema.partial().parse(variables.updates);
      return dataService.updateMemoryPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update memory permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdatePeoplePickerPermissionsMutation = (
  options?: t.UpdatePeoplePickerPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdatePeoplePickerPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      peoplePickerPermissionsSchema.partial().parse(variables.updates);
      return dataService.updatePeoplePickerPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update people picker permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateMCPServersPermissionsMutation = (
  options?: t.UpdateMCPServersPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateMCPServersPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      mcpServersPermissionsSchema.partial().parse(variables.updates);
      return dataService.updateMCPServersPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update MCP servers permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateMarketplacePermissionsMutation = (
  options?: t.UpdateMarketplacePermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateMarketplacePermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      marketplacePermissionsSchema.partial().parse(variables.updates);
      return dataService.updateMarketplacePermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update marketplace permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};

export const useUpdateRemoteAgentsPermissionsMutation = (
  options?: t.UpdateRemoteAgentsPermOptions,
): UseMutationResult<
  t.UpdatePermResponse,
  t.TError | undefined,
  t.UpdateRemoteAgentsPermVars,
  unknown
> => {
  const queryClient = useQueryClient();
  const { onMutate, onSuccess, onError } = options ?? {};
  return useMutation(
    (variables) => {
      remoteAgentsPermissionsSchema.partial().parse(variables.updates);
      return dataService.updateRemoteAgentsPermissions(variables);
    },
    {
      onSuccess: (data, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.roles, variables.roleName]);
        if (onSuccess) {
          onSuccess(data, variables, context);
        }
      },
      onError: (...args) => {
        const error = args[0];
        if (error != null) {
          console.error('Failed to update remote agents permissions:', error);
        }
        if (onError) {
          onError(...args);
        }
      },
      onMutate,
    },
  );
};
