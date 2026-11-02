import { useEffect, useMemo, useState } from 'react';
import { Users } from 'lucide-react';
import { PermissionTypes, Permissions, roleDefaults, SystemRoles } from 'librechat-data-provider';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  Button,
  Checkbox,
  Input,
  Label,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
  Spinner,
  useToastContext,
} from '@librechat/client';
import type { AdminRole } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import {
  useAddAdminRoleMemberByIdMutation,
  useGetAdminRoleMembersById,
  useGetAdminRoleById,
  useListRoles,
  useRemoveAdminRoleMemberByIdMutation,
  useSearchAdminUsers,
  useUpdateAdminRoleMutation,
  useUpdateAdminRolePermissionsByIdMutation,
} from '~/data-provider';
import { getResponseErrorCode } from '~/utils/errors';
import { useLocalize } from '~/hooks';

const MEMBER_PAGE_SIZE = 50;
const EMAIL_WRITE_PERMISSIONS = new Set<string>([
  Permissions.CREATE,
  Permissions.UPDATE,
  Permissions.DELETE,
]);
const DEFAULT_PERMISSION_MAPS = [
  roleDefaults[SystemRoles.USER].permissions,
  roleDefaults[SystemRoles.ADMIN].permissions,
] as Array<Record<string, Record<string, boolean>>>;
const KNOWN_PERMISSION_TYPES = new Set<string>(Object.values(PermissionTypes));
const KNOWN_PERMISSION_BITS = new Set<string>(Object.values(Permissions));
const DUPLICATE_ROLE_NAME_IN_SCOPE = 'ROLE_NAME_DUPLICATED_IN_SCOPE';
type Localize = ReturnType<typeof useLocalize>;
type PermissionTypeTranslationKey = Extract<
  TranslationKeys,
  `com_ui_role_permission_type_${string}`
>;
type PermissionBitTranslationKey = Extract<TranslationKeys, `com_ui_role_permission_bit_${string}`>;

function humanizePermissionIdentifier(identifier: string): string {
  return identifier
    .split('_')
    .map((part) => {
      if (part === 'MCP' || part === 'OBO') return part;
      if (part === 'WHATSAPP') return 'WhatsApp';
      return part.charAt(0) + part.slice(1).toLowerCase();
    })
    .join(' ');
}

function permissionTypeLabel(type: string, localize: Localize): string {
  if (!KNOWN_PERMISSION_TYPES.has(type)) return humanizePermissionIdentifier(type);
  return localize(
    `com_ui_role_permission_type_${type.toLowerCase()}` as PermissionTypeTranslationKey,
  );
}

function permissionBitLabel(bit: string, localize: Localize): string {
  if (!KNOWN_PERMISSION_BITS.has(bit)) return humanizePermissionIdentifier(bit);
  return localize(`com_ui_role_permission_bit_${bit.toLowerCase()}` as PermissionBitTranslationKey);
}

function permissionTypesFor(role: AdminRole): string[] {
  const types = new Set([
    ...DEFAULT_PERMISSION_MAPS.flatMap((permissions) => Object.keys(permissions)),
    ...Object.keys(role.permissions ?? {}),
  ]);
  return [...types]
    .filter((type) => {
      const roleBlock = role.permissions?.[type];
      return (
        Object.keys(roleBlock ?? {}).length > 0 ||
        DEFAULT_PERMISSION_MAPS.some(
          (permissions) => Object.keys(permissions[type] ?? {}).length > 0,
        )
      );
    })
    .sort();
}

function permissionBitsFor(role: AdminRole, type: string): string[] {
  const bits = new Set([
    ...DEFAULT_PERMISSION_MAPS.flatMap((permissions) => Object.keys(permissions[type] ?? {})),
    ...Object.keys(role.permissions?.[type] ?? {}),
  ]);
  return [...bits].sort();
}

function isPermissionEnableUnavailable(type: string, bit: string, value: boolean): boolean {
  if (value) return false;
  if (type === PermissionTypes.LEAF_CALENDAR) return true;
  return type === PermissionTypes.LEAF_EMAIL && EMAIL_WRITE_PERMISSIONS.has(bit);
}

export default function RoleManagement() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const [open, setOpen] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [description, setDescription] = useState('');
  const [permissionDraft, setPermissionDraft] = useState<Record<string, Record<string, boolean>>>(
    {},
  );
  const [memberOffset, setMemberOffset] = useState(0);
  const [searchText, setSearchText] = useState('');
  const [memberToRemove, setMemberToRemove] = useState<{
    userId: string;
    name: string;
  } | null>(null);

  const roleList = useListRoles({ enabled: open });
  const selectedRole = roleList.data?.roles.find((role) => role._id === selectedRoleId);
  const roleDetail = useGetAdminRoleById(selectedRoleId, open && !!selectedRoleId);
  const role = roleDetail.data?.role ?? selectedRole;
  const hasDuplicateRoleName =
    !!role &&
    (roleList.data?.roles.some(
      (candidate) =>
        candidate._id !== role._id &&
        candidate.name === role.name &&
        (candidate.tenantId ?? null) === (role.tenantId ?? null),
    ) ??
      false);
  const members = useGetAdminRoleMembersById(selectedRoleId, MEMBER_PAGE_SIZE, memberOffset, {
    enabled: open && !!selectedRoleId,
  });
  const searchQuery = searchText.trim();
  const userSearch = useSearchAdminUsers(searchQuery, { enabled: open && searchQuery.length >= 2 });
  const updateRole = useUpdateAdminRoleMutation();
  const updatePermissions = useUpdateAdminRolePermissionsByIdMutation();
  const addMember = useAddAdminRoleMemberByIdMutation();
  const removeMember = useRemoveAdminRoleMemberByIdMutation();
  const rolePermissionTypes = useMemo(() => (role ? permissionTypesFor(role) : []), [role]);

  useEffect(() => {
    const roles = roleList.data?.roles;
    if (!roles) return;
    setSelectedRoleId((current) =>
      roles.some((item) => item._id === current) ? current : (roles[0]?._id ?? ''),
    );
  }, [roleList.data]);

  useEffect(() => {
    setDescription(role?.description ?? '');
    setPermissionDraft({});
  }, [role?._id, role?.description, role?.permissions]);

  useEffect(() => {
    setMemberOffset(0);
    setSearchText('');
  }, [selectedRoleId]);

  const closeDialog = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearchText('');
      setMemberToRemove(null);
    }
  };

  const saveDescription = async () => {
    if (!role || description === (role.description ?? '')) return;
    try {
      await updateRole.mutateAsync({ roleId: role._id, description });
      showToast({ status: 'success', message: localize('com_ui_role_save_success') });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_role_save_error') });
    }
  };

  const savePermissions = async () => {
    if (!role || Object.keys(permissionDraft).length === 0) return;
    try {
      await updatePermissions.mutateAsync({
        roleId: role._id,
        permissions: permissionDraft,
      });
      setPermissionDraft({});
      showToast({ status: 'success', message: localize('com_ui_role_save_success') });
    } catch (error) {
      const message =
        getResponseErrorCode(error) === DUPLICATE_ROLE_NAME_IN_SCOPE
          ? localize('com_ui_role_duplicate_scope_notice')
          : localize('com_ui_role_save_error');
      showToast({ status: 'error', message });
    }
  };

  const addUser = async (userId: string) => {
    if (!role) return;
    try {
      await addMember.mutateAsync({ roleId: role._id, userId });
      setSearchText('');
      showToast({ status: 'success', message: localize('com_ui_role_member_added') });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_role_member_update_error') });
    }
  };

  const confirmRemoveMember = async () => {
    if (!role || !memberToRemove) return;
    try {
      await removeMember.mutateAsync({ roleId: role._id, userId: memberToRemove.userId });
      if (memberOffset > 0 && members.data?.members.length === 1) {
        setMemberOffset((offset) => Math.max(0, offset - MEMBER_PAGE_SIZE));
      }
      setMemberToRemove(null);
      showToast({ status: 'success', message: localize('com_ui_role_member_removed') });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_role_member_update_error') });
    }
  };

  const isBusy =
    updateRole.isLoading ||
    updatePermissions.isLoading ||
    addMember.isLoading ||
    removeMember.isLoading;

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Users className="mr-2 size-4" aria-hidden="true" />
        {localize('com_ui_role_management_open')}
      </Button>
      <OGDialog open={open} onOpenChange={closeDialog}>
        <OGDialogContent className="w-11/12 max-w-4xl">
          <OGDialogHeader>
            <OGDialogTitle>{localize('com_ui_role_management_title')}</OGDialogTitle>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_role_management_description')}
            </p>
          </OGDialogHeader>

          {roleList.isLoading && (
            <div className="flex items-center justify-center py-8" role="status">
              <Spinner />
              <span className="sr-only">{localize('com_ui_loading')}</span>
            </div>
          )}
          {!roleList.isLoading && roleList.isError && (
            <div className="space-y-2">
              <p className="text-text-destructive text-sm" role="alert">
                {localize('com_ui_role_load_error')}
              </p>
              <Button variant="outline" onClick={() => void roleList.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            </div>
          )}
          {!roleList.isLoading && !roleList.isError && !roleList.data?.roles.length && (
            <p className="text-text-secondary text-sm">{localize('com_ui_role_no_roles')}</p>
          )}
          {!roleList.isLoading && !roleList.isError && !!roleList.data?.roles.length && (
            <div className="max-h-[68vh] space-y-5 overflow-y-auto pr-1">
              <div className="space-y-2">
                <Label htmlFor="admin-role-select">{localize('com_ui_role_select_label')}</Label>
                <select
                  id="admin-role-select"
                  className="border-border-medium bg-surface-primary text-text-primary focus:ring-focus-control h-10 w-full rounded-md border px-3 text-sm focus:ring-2 focus:outline-hidden"
                  value={selectedRoleId}
                  onChange={(event) => setSelectedRoleId(event.target.value)}
                >
                  {roleList.data.roles.map((item) => (
                    <option key={item._id} value={item._id}>
                      {item.name} (
                      {item.tenantId
                        ? localize('com_ui_role_scope_tenant')
                        : localize('com_ui_role_scope_system')}
                      )
                    </option>
                  ))}
                </select>
              </div>

              {roleDetail.isLoading && (
                <div className="flex items-center gap-2 py-4" role="status">
                  <Spinner />
                  <span className="text-text-secondary text-sm">{localize('com_ui_loading')}</span>
                </div>
              )}
              {!roleDetail.isLoading && (roleDetail.isError || !role) && (
                <div className="space-y-2">
                  <p className="text-text-destructive text-sm" role="alert">
                    {localize('com_ui_role_load_error')}
                  </p>
                  <Button variant="outline" onClick={() => void roleDetail.refetch()}>
                    {localize('com_ui_retry')}
                  </Button>
                </div>
              )}
              {!roleDetail.isLoading && !roleDetail.isError && role && (
                <>
                  <section className="space-y-3">
                    <h3 className="text-text-primary text-sm font-semibold">
                      {localize('com_ui_role_details')}: {role.name}
                    </h3>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="min-w-0 flex-1 space-y-2">
                        <Label htmlFor="admin-role-description">
                          {localize('com_ui_role_description')}
                        </Label>
                        <Input
                          id="admin-role-description"
                          value={description}
                          maxLength={2000}
                          onChange={(event) => setDescription(event.target.value)}
                        />
                      </div>
                      <Button
                        disabled={isBusy || description === (role.description ?? '')}
                        onClick={() => void saveDescription()}
                      >
                        {localize(updateRole.isLoading ? 'com_ui_saving' : 'com_ui_save')}
                      </Button>
                    </div>
                  </section>

                  <section className="space-y-3">
                    <div>
                      <h3 className="text-text-primary text-sm font-semibold">
                        {localize('com_ui_role_permissions')}
                      </h3>
                      <p className="text-text-secondary text-xs">
                        {localize('com_ui_role_permissions_description')}
                      </p>
                    </div>
                    {hasDuplicateRoleName && (
                      <p className="text-text-destructive text-sm" role="alert">
                        {localize('com_ui_role_duplicate_scope_notice')}
                      </p>
                    )}
                    {rolePermissionTypes.length === 0 ? (
                      <p className="text-text-secondary text-sm">
                        {localize('com_ui_role_no_permissions')}
                      </p>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {rolePermissionTypes.map((type) => (
                          <fieldset
                            key={type}
                            className="border-border-light bg-surface-secondary min-w-0 space-y-2 rounded-lg border p-3"
                          >
                            <legend className="text-text-primary px-1 text-xs font-semibold">
                              {permissionTypeLabel(type, localize)}
                            </legend>
                            {permissionBitsFor(role, type).map((bit) => {
                              const currentValue =
                                permissionDraft[type]?.[bit] ??
                                role.permissions?.[type]?.[bit] ??
                                false;
                              const typeLabel = permissionTypeLabel(type, localize);
                              const bitLabel = permissionBitLabel(bit, localize);
                              const label = localize('com_ui_role_permission_toggle', {
                                0: typeLabel,
                                1: bitLabel,
                              });
                              return (
                                <label
                                  key={bit}
                                  className="text-text-primary flex min-h-8 items-center gap-2 text-sm"
                                >
                                  <Checkbox
                                    checked={currentValue}
                                    disabled={
                                      isBusy ||
                                      hasDuplicateRoleName ||
                                      isPermissionEnableUnavailable(type, bit, currentValue)
                                    }
                                    aria-label={label}
                                    onCheckedChange={(checked) =>
                                      setPermissionDraft((current) => ({
                                        ...current,
                                        [type]: {
                                          ...role.permissions?.[type],
                                          ...current[type],
                                          [bit]: checked === true,
                                        },
                                      }))
                                    }
                                  />
                                  <span>{bitLabel}</span>
                                </label>
                              );
                            })}
                          </fieldset>
                        ))}
                      </div>
                    )}
                    <div className="flex justify-end">
                      <Button
                        disabled={
                          isBusy ||
                          hasDuplicateRoleName ||
                          Object.keys(permissionDraft).length === 0
                        }
                        onClick={() => void savePermissions()}
                      >
                        {localize(
                          updatePermissions.isLoading
                            ? 'com_ui_saving'
                            : 'com_ui_role_save_permissions',
                        )}
                      </Button>
                    </div>
                  </section>

                  <section className="space-y-3">
                    <div>
                      <h3 className="text-text-primary text-sm font-semibold">
                        {localize('com_ui_role_members')} ({members.data?.total ?? 0})
                      </h3>
                      {role.name === SystemRoles.USER && (
                        <p className="text-text-secondary mt-1 text-xs">
                          {localize('com_ui_role_default_membership_notice')}
                        </p>
                      )}
                    </div>
                    {role.name !== SystemRoles.USER && (
                      <div className="space-y-2">
                        <Label htmlFor="admin-role-member-search">
                          {localize('com_ui_role_search_members')}
                        </Label>
                        <Input
                          id="admin-role-member-search"
                          value={searchText}
                          minLength={2}
                          autoComplete="off"
                          placeholder={localize('com_ui_search_default_placeholder')}
                          onChange={(event) => setSearchText(event.target.value)}
                        />
                        {searchQuery.length === 1 && (
                          <p className="text-text-secondary text-xs">
                            {localize('com_ui_role_search_minimum')}
                          </p>
                        )}
                        {userSearch.isError && (
                          <div className="space-y-2">
                            <p className="text-text-destructive text-sm" role="alert">
                              {localize('com_ui_role_search_error')}
                            </p>
                            <Button variant="outline" onClick={() => void userSearch.refetch()}>
                              {localize('com_ui_retry')}
                            </Button>
                          </div>
                        )}
                        {userSearch.isLoading && (
                          <p className="text-text-secondary text-sm" role="status">
                            {localize('com_ui_loading')}
                          </p>
                        )}
                        {userSearch.data?.users.length === 0 && (
                          <p className="text-text-secondary text-sm">
                            {localize('com_ui_role_search_no_results')}
                          </p>
                        )}
                        {userSearch.data?.capped && (
                          <p className="text-text-secondary text-xs" role="status">
                            {localize('com_ui_role_search_capped')}
                          </p>
                        )}
                        {userSearch.data?.users.map((user) => (
                          <div
                            key={user.id}
                            className="border-border-light flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="text-text-primary truncate text-sm">{user.name}</p>
                              <p className="text-text-secondary truncate text-xs">{user.email}</p>
                            </div>
                            {user.role === role.name ? (
                              <p className="text-text-secondary text-xs">
                                {localize('com_ui_role_already_member')}
                              </p>
                            ) : (
                              <Button
                                variant="outline"
                                disabled={isBusy}
                                aria-label={localize('com_ui_role_add_member_named', {
                                  name: user.name,
                                })}
                                onClick={() => void addUser(user.id)}
                              >
                                {localize('com_ui_role_add_member')}
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {members.isLoading && (
                      <p className="text-text-secondary text-sm" role="status">
                        {localize('com_ui_loading')}
                      </p>
                    )}
                    {!members.isLoading && members.isError && (
                      <div className="space-y-2">
                        <p className="text-text-destructive text-sm" role="alert">
                          {localize('com_ui_role_members_load_error')}
                        </p>
                        <Button variant="outline" onClick={() => void members.refetch()}>
                          {localize('com_ui_retry')}
                        </Button>
                      </div>
                    )}
                    {!members.isLoading && !members.isError && !!members.data?.members.length && (
                      <>
                        <ul className="divide-border-light divide-y">
                          {members.data.members.map((member) => (
                            <li
                              key={member.userId}
                              className="flex items-center justify-between gap-3 py-2"
                            >
                              <div className="min-w-0">
                                <p className="text-text-primary truncate text-sm">{member.name}</p>
                                <p className="text-text-secondary truncate text-xs">
                                  {member.email}
                                </p>
                              </div>
                              {role.name !== SystemRoles.USER && (
                                <Button
                                  variant="outline"
                                  disabled={isBusy}
                                  aria-label={localize('com_ui_role_remove_member_named', {
                                    name: member.name,
                                  })}
                                  onClick={() =>
                                    setMemberToRemove({
                                      userId: member.userId,
                                      name: member.name,
                                    })
                                  }
                                >
                                  {localize('com_ui_role_remove_member')}
                                </Button>
                              )}
                            </li>
                          ))}
                        </ul>
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-text-secondary text-xs">
                            {members.data.offset + 1}–
                            {Math.min(
                              members.data.offset + members.data.members.length,
                              members.data.total,
                            )}{' '}
                            / {members.data.total}
                          </p>
                          <div className="flex gap-2">
                            <Button
                              variant="outline"
                              disabled={memberOffset === 0}
                              onClick={() =>
                                setMemberOffset((offset) => Math.max(0, offset - MEMBER_PAGE_SIZE))
                              }
                            >
                              {localize('com_ui_previous')}
                            </Button>
                            <Button
                              variant="outline"
                              disabled={memberOffset + MEMBER_PAGE_SIZE >= members.data.total}
                              onClick={() => setMemberOffset((offset) => offset + MEMBER_PAGE_SIZE)}
                            >
                              {localize('com_ui_next')}
                            </Button>
                          </div>
                        </div>
                      </>
                    )}
                    {!members.isLoading && !members.isError && !members.data?.members.length && (
                      <p className="text-text-secondary text-sm">
                        {localize('com_ui_role_no_members')}
                      </p>
                    )}
                  </section>
                </>
              )}
            </div>
          )}
        </OGDialogContent>
      </OGDialog>

      <AlertDialog
        open={memberToRemove !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !removeMember.isLoading) setMemberToRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{localize('com_ui_role_remove_member_confirm_title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {localize('com_ui_role_remove_member_confirm_description', {
              name: memberToRemove?.name ?? '',
            })}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <Button
              variant="outline"
              disabled={removeMember.isLoading}
              onClick={() => setMemberToRemove(null)}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={!memberToRemove || removeMember.isLoading}
              onClick={() => void confirmRemoveMember()}
            >
              {localize('com_ui_role_remove_member')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
