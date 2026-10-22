import { useMemo, useState, useCallback } from 'react';
import { SystemRoles, roleDefaults, isSystemRoleName } from 'librechat-data-provider';
import type { PermissionTypes, TRole } from 'librechat-data-provider';
import { useGetRole, useListRoles } from '~/data-provider';
import { useAuthContext } from './AuthContext';

export function useRoleSelector(permissionType: PermissionTypes) {
  const { user, roles } = useAuthContext();
  const [selectedRole, setSelectedRole] = useState<string>(SystemRoles.USER);

  const {
    data: roleList,
    isLoading: isRoleListLoading,
    isError: isRoleListError,
    refetch: retryRoleList,
  } = useListRoles({ enabled: user?.role === SystemRoles.ADMIN });

  const isSelectedCustomRole = !isSystemRoleName(selectedRole);

  const {
    data: selectedRoleData = null,
    isLoading: isRoleLoading,
    isError: isRoleError,
    refetch: retryRole,
  } = useGetRole(selectedRole, {
    enabled: user?.role === SystemRoles.ADMIN,
    refetchOnMount: true,
  });

  const resolvePermissions = useCallback(
    (role: string, customData: TRole | null) => {
      const isCustom = !isSystemRoleName(role);
      if (customData?.permissions?.[permissionType]) {
        return customData.permissions[permissionType];
      }
      if (!isCustom && roles?.[role]?.permissions?.[permissionType]) {
        return roles[role]?.permissions[permissionType];
      }
      const defaults = !isCustom
        ? roleDefaults[role as SystemRoles]
        : roleDefaults[SystemRoles.USER];
      return defaults.permissions[permissionType];
    },
    [roles, permissionType],
  );

  const defaultValues = useMemo(
    () => resolvePermissions(selectedRole, selectedRoleData),
    [resolvePermissions, selectedRole, selectedRoleData],
  );

  const availableRoleNames = useMemo(() => {
    const names = roleList?.roles?.map((r) => r.name);
    return names?.length ? names : [SystemRoles.USER, SystemRoles.ADMIN];
  }, [roleList]);

  const roleDropdownItems = useMemo(
    () => availableRoleNames.map((role) => ({ label: role, onClick: () => setSelectedRole(role) })),
    [availableRoleNames],
  );

  return {
    selectedRole,
    setSelectedRole,
    isSelectedCustomRole,
    isCustomRoleLoading: isSelectedCustomRole && isRoleLoading,
    isCustomRoleError: isSelectedCustomRole && isRoleError,
    isRoleListLoading,
    isRoleListError,
    isRoleLoading,
    isRoleError,
    isRoleReady: selectedRoleData != null && !isRoleError,
    retryRoleList,
    retryRole,
    defaultValues,
    roleDropdownItems,
  };
}
