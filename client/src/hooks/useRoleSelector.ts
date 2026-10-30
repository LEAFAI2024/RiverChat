import { useMemo, useState, useCallback } from 'react';
import { SystemRoles, roleDefaults, isSystemRoleName } from 'librechat-data-provider';
import type { PermissionTypes, TRole } from 'librechat-data-provider';
import { useGetRole, useGetAdminRoleById, useListRoles } from '~/data-provider';
import { useAuthContext } from './AuthContext';
import useLocalize from './useLocalize';

export function useRoleSelector(permissionType: PermissionTypes, byId = false) {
  const { user, roles } = useAuthContext();
  const localize = useLocalize();
  const [selectedRoleName, setSelectedRole] = useState<string>(SystemRoles.USER);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const {
    data: roleList,
    isLoading: isRoleListLoading,
    isError: isRoleListError,
    refetch: retryRoleList,
  } = useListRoles({ enabled: user?.role === SystemRoles.ADMIN });

  const defaultUsers = roleList?.roles?.filter((r) => r.name === SystemRoles.USER) ?? [];
  const selectedRoleId = selectedId ?? (defaultUsers.length === 1 ? defaultUsers[0]._id : '');
  const scopedRole = roleList?.roles?.find((r) => r._id === selectedRoleId);
  const selectedRole = byId ? (scopedRole?.name ?? '') : selectedRoleName;
  const isSelectedCustomRole = !isSystemRoleName(selectedRole);
  const scopedQuery = useGetAdminRoleById(selectedRoleId, byId && user?.role === SystemRoles.ADMIN);

  const {
    data: legacyRoleData = null,
    isLoading: isLegacyLoading,
    isError: isLegacyError,
    refetch: retryLegacy,
  } = useGetRole(selectedRole, {
    enabled: !byId && user?.role === SystemRoles.ADMIN,
    refetchOnMount: true,
  });

  const selectedRoleData = byId ? (scopedQuery.data?.role ?? null) : legacyRoleData;
  const isRoleLoading = byId ? !!selectedRoleId && scopedQuery.isLoading : isLegacyLoading;
  const isRoleError = byId ? scopedQuery.isError : isLegacyError;
  const retryRole = byId ? scopedQuery.refetch : retryLegacy;

  const resolvePermissions = useCallback(
    (
      role: string,
      customData: TRole | { permissions?: Record<string, Record<string, boolean>> } | null,
    ) => {
      const isCustom = !isSystemRoleName(role);
      if (customData?.permissions?.[permissionType]) {
        return customData.permissions[permissionType];
      }
      if (byId) return {};
      if (!isCustom && roles?.[role]?.permissions?.[permissionType]) {
        return roles[role]?.permissions[permissionType];
      }
      const defaults = !isCustom
        ? roleDefaults[role as SystemRoles]
        : roleDefaults[SystemRoles.USER];
      return defaults.permissions[permissionType];
    },
    [roles, permissionType, byId],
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
    () =>
      byId
        ? (roleList?.roles ?? []).map((role) => ({
            label: `${role.name} (${role.tenantId ?? localize('com_ui_role_scope_system')})`,
            onClick: () => setSelectedId(role._id),
          }))
        : availableRoleNames.map((role) => ({ label: role, onClick: () => setSelectedRole(role) })),
    [availableRoleNames, byId, roleList, localize],
  );

  return {
    selectedRole,
    selectedRoleId: byId ? selectedRoleId : undefined,
    selectedRoleLabel:
      byId && scopedRole
        ? `${scopedRole.name} (${scopedRole.tenantId ?? localize('com_ui_role_scope_system')})`
        : selectedRole,
    setSelectedRole,
    isSelectedCustomRole,
    isCustomRoleLoading: isSelectedCustomRole && isRoleLoading,
    isCustomRoleError: isSelectedCustomRole && isRoleError,
    isRoleListLoading,
    isRoleListError,
    isRoleLoading,
    isRoleError,
    isRoleReady:
      selectedRoleData != null &&
      !isRoleError &&
      (!byId || (scopedRole != null && scopedQuery.data?.role._id === selectedRoleId)),
    retryRoleList,
    retryRole,
    defaultValues,
    roleDropdownItems,
  };
}
