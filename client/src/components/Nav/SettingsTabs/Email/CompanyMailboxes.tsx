import { useState } from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { Button, Checkbox, Input, Label, useToastContext } from '@librechat/client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CompanyMailboxGrant,
  CompanyMailboxInput,
  CompanyMailboxSummary,
} from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useLocalize } from '~/hooks';

type Draft = Omit<CompanyMailboxInput, 'reason'> & { reason: string; active: boolean };

const emptyDraft = (): Draft => ({
  displayName: '',
  emailAddress: '',
  authUsername: '',
  authSecret: '',
  grants: [],
  reason: '',
  active: true,
});

function getErrorKey(
  error: unknown,
):
  | 'com_ui_company_mailbox_audit_unavailable'
  | 'com_ui_company_mailbox_credentials_rejected'
  | 'com_ui_company_mailbox_credentials_required'
  | 'com_ui_company_mailbox_identity_mismatch'
  | 'com_ui_company_mailbox_login_username_invalid'
  | 'com_ui_company_mailbox_provider_unavailable'
  | 'com_ui_company_mailbox_email_exists'
  | 'com_ui_company_mailbox_save_failed' {
  const code = (error as { response?: { data?: { error_code?: string } } })?.response?.data
    ?.error_code;
  if (code === 'COMPANY_MAILBOX_EMAIL_EXISTS') return 'com_ui_company_mailbox_email_exists';
  if (code === 'COMPANY_MAILBOX_CREDENTIALS_REJECTED') {
    return 'com_ui_company_mailbox_credentials_rejected';
  }
  if (code === 'COMPANY_MAILBOX_CREDENTIALS_REQUIRED') {
    return 'com_ui_company_mailbox_credentials_required';
  }
  if (code === 'COMPANY_MAILBOX_IDENTITY_MISMATCH') {
    return 'com_ui_company_mailbox_identity_mismatch';
  }
  if (code === 'COMPANY_MAILBOX_USERNAME_INVALID') {
    return 'com_ui_company_mailbox_login_username_invalid';
  }
  if (code === 'COMPANY_MAILBOX_PROVIDER_UNAVAILABLE') {
    return 'com_ui_company_mailbox_provider_unavailable';
  }
  return code === 'COMPANY_MAILBOX_AUDIT_UNAVAILABLE'
    ? 'com_ui_company_mailbox_audit_unavailable'
    : 'com_ui_company_mailbox_save_failed';
}

export default function CompanyMailboxes() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const list = useQuery([QueryKeys.adminCompanyMailboxes], dataService.listAdminCompanyMailboxes, {
    retry: false,
  });
  const groups = useInfiniteQuery(
    ['adminCompanyMailboxGroups'],
    ({ pageParam = 0 }) => dataService.listAdminGroups(100, pageParam),
    {
      getNextPageParam: (page) =>
        page.offset + page.limit < page.total ? page.offset + page.limit : undefined,
      retry: false,
    },
  );
  const membersQuery = useInfiniteQuery(
    ['adminCompanyMailboxMembers', groupId],
    ({ pageParam = 0 }) => dataService.listAdminGroupMembers(groupId, 100, pageParam),
    {
      enabled: Boolean(groupId),
      getNextPageParam: (page) =>
        page.offset + page.limit < page.total ? page.offset + page.limit : undefined,
      retry: false,
    },
  );
  const groupOptions = groups.data?.pages.flatMap((page) => page.groups) ?? [];
  const members = membersQuery.data?.pages.flatMap((page) => page.members) ?? [];
  const resetDraft = () => {
    setDraft(null);
    setEditingId(null);
    setGroupId('');
    setSelectedUserIds([]);
  };
  const save = useMutation(
    (
      input:
        | CompanyMailboxInput
        | { id: string; input: Parameters<typeof dataService.updateAdminCompanyMailbox>[1] },
    ) =>
      'id' in input
        ? dataService.updateAdminCompanyMailbox(input.id, input.input)
        : dataService.createAdminCompanyMailbox(input),
    {
      onSuccess: async () => {
        await queryClient.invalidateQueries([QueryKeys.adminCompanyMailboxes]);
        showToast({ status: 'success', message: localize('com_ui_company_mailbox_saved') });
        resetDraft();
      },
      onError: async (error) => {
        const errorCode = (error as { response?: { data?: { error_code?: string } } })?.response
          ?.data?.error_code;
        if (errorCode === 'COMPANY_MAILBOX_EMAIL_EXISTS') {
          await queryClient.invalidateQueries([QueryKeys.adminCompanyMailboxes]);
        }
        const committed =
          (error as { response?: { data?: { committed?: boolean } } })?.response?.data
            ?.committed === true;
        if (committed) {
          await queryClient.invalidateQueries([QueryKeys.adminCompanyMailboxes]);
          resetDraft();
        }
        showToast({
          status: 'error',
          message: localize(
            committed ? 'com_ui_company_mailbox_saved_audit_warning' : getErrorKey(error),
          ),
        });
      },
    },
  );
  const beginEdit = (mailbox: CompanyMailboxSummary) => {
    setEditingId(mailbox.id);
    setGroupId('');
    setSelectedUserIds([]);
    setDraft({
      displayName: mailbox.displayName,
      emailAddress: mailbox.emailAddress,
      authUsername: mailbox.authUsername,
      authSecret: '',
      grants: mailbox.grants,
      reason: '',
      active: mailbox.active,
    });
  };

  const addGrant = () => {
    if (!groupId || selectedUserIds.length === 0) return;
    const next: CompanyMailboxGrant = { groupId, userIds: selectedUserIds };
    setDraft((current) => {
      if (!current) return current;
      const grants = current.grants.filter((grant) => grant.groupId !== groupId);
      return { ...current, grants: [...grants, next] };
    });
    setGroupId('');
    setSelectedUserIds([]);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    if (editingId) {
      const { reason, active, authSecret, ...fields } = draft;
      const authUsername = fields.authUsername?.trim();
      save.mutate({
        id: editingId,
        input: {
          ...fields,
          ...(authUsername ? { authUsername } : {}),
          ...(authSecret ? { authSecret } : {}),
          active,
          reason,
          expectedRevision: list.data?.mailboxes.find(({ id }) => id === editingId)?.revision ?? 0,
        },
      });
      return;
    }
    const { authUsername, ...fields } = draft;
    save.mutate({
      ...fields,
      ...(authUsername?.trim() ? { authUsername: authUsername.trim() } : {}),
    });
  };

  const setField = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const credentialAutoComplete = editingId ? 'current-password' : 'new-password';

  return (
    <section className="border-border-light space-y-3 border-t pt-4">
      <div>
        <h3 className="text-text-primary text-sm font-medium">
          {localize('com_ui_company_mailboxes_title')}
        </h3>
        <p className="text-text-secondary mt-1 text-xs">
          {localize('com_ui_company_mailboxes_description')}
        </p>
      </div>
      {list.isLoading && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_loading')}
        </p>
      )}
      {list.isError && (
        <div className="space-y-2">
          <p role="alert" className="text-text-secondary text-sm">
            {localize('com_ui_company_mailbox_load_failed')}
          </p>
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {!list.isLoading && !list.isError && (
        <div className="space-y-2">
          {list.data?.mailboxes.length ? (
            list.data.mailboxes.map((mailbox) => (
              <div
                key={mailbox.id}
                className="border-border-light flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
              >
                <div>
                  <p className="text-text-primary text-sm font-medium">{mailbox.displayName}</p>
                  <p className="text-text-secondary text-xs">{mailbox.emailAddress}</p>
                  <p className="text-text-secondary text-xs">
                    {localize('com_ui_company_mailbox_grant_count', {
                      0: mailbox.grants.reduce((count, grant) => count + grant.userIds.length, 0),
                    })}
                    {!mailbox.active ? ` · ${localize('com_ui_company_mailbox_inactive')}` : ''}
                  </p>
                  <p className="text-text-secondary text-xs">
                    {localize(
                      mailbox.connectionVerified
                        ? 'com_ui_company_mailbox_connection_verified'
                        : 'com_ui_company_mailbox_reconnect_required',
                    )}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => beginEdit(mailbox)}>
                  {localize('com_ui_edit')}
                </Button>
              </div>
            ))
          ) : (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_company_mailbox_empty')}
            </p>
          )}
        </div>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setEditingId(null);
          setGroupId('');
          setSelectedUserIds([]);
          setDraft(emptyDraft());
        }}
      >
        {localize('com_ui_company_mailbox_add')}
      </Button>
      {draft && (
        <form className="border-border-light space-y-3 rounded-lg border p-3" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['displayName', 'com_ui_company_mailbox_display_name', 'text'],
                ['emailAddress', 'com_ui_company_mailbox_email', 'email'],
                ['authSecret', 'com_ui_company_mailbox_secret', 'password'],
              ] as const
            ).map(([key, label, type]) => (
              <div key={key} className="space-y-1">
                <Label htmlFor={`company-mailbox-${key}`}>{localize(label)}</Label>
                <Input
                  id={`company-mailbox-${key}`}
                  type={type}
                  required={key !== 'authSecret' || !editingId}
                  autoComplete={key === 'authSecret' ? credentialAutoComplete : 'off'}
                  value={draft[key]}
                  onChange={(event) => setField(key, event.target.value as Draft[typeof key])}
                />
              </div>
            ))}
          </div>
          <p className="text-text-secondary text-xs">
            {localize('com_ui_company_mailbox_roundcube_verification')}
          </p>
          <details className="border-border-light rounded-md border p-3">
            <summary className="text-text-primary cursor-pointer text-sm font-medium">
              {localize('com_ui_company_mailbox_advanced')}
            </summary>
            <div className="mt-3 space-y-1">
              <Label htmlFor="company-mailbox-authUsername">
                {localize('com_ui_company_mailbox_login_username')}
              </Label>
              <Input
                id="company-mailbox-authUsername"
                type="text"
                autoComplete="off"
                value={draft.authUsername}
                onChange={(event) => setField('authUsername', event.target.value)}
              />
              <p className="text-text-secondary text-xs">
                {localize('com_ui_company_mailbox_login_username_hint')}
              </p>
            </div>
          </details>
          <div className="space-y-2">
            <Label htmlFor="company-mailbox-group">
              {localize('com_ui_company_mailbox_assign_group')}
            </Label>
            <div className="flex flex-wrap gap-2">
              <select
                id="company-mailbox-group"
                className="border-border-medium bg-surface-primary min-w-48 rounded-md border px-3 py-2 text-sm"
                value={groupId}
                onChange={(event) => {
                  const nextGroupId = event.target.value;
                  setGroupId(nextGroupId);
                  setSelectedUserIds(
                    draft.grants.find((grant) => grant.groupId === nextGroupId)?.userIds ?? [],
                  );
                }}
              >
                <option value="">{localize('com_ui_company_mailbox_select_group')}</option>
                {groupOptions.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addGrant}
                disabled={!groupId || selectedUserIds.length === 0}
              >
                {localize('com_ui_company_mailbox_add_assignment')}
              </Button>
            </div>
            {membersQuery.isLoading ? (
              <p role="status" className="text-text-secondary text-xs">
                {localize('com_ui_loading')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {members.map((member) => (
                  <label key={member.userId} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      aria-label={`${member.name}${member.email ? ` (${member.email})` : ''}`}
                      checked={selectedUserIds.includes(member.userId)}
                      onCheckedChange={(checked) =>
                        setSelectedUserIds((current) =>
                          checked
                            ? [...current, member.userId]
                            : current.filter((id) => id !== member.userId),
                        )
                      }
                    />
                    {member.name}
                    {member.email ? ` (${member.email})` : ''}
                  </label>
                ))}
              </div>
            )}
            <ul className="space-y-1 text-xs">
              {draft.grants.map((grant) => (
                <li key={grant.groupId} className="flex items-center gap-2">
                  <span>
                    {groupOptions.find((group) => group.id === grant.groupId)?.name ??
                      grant.groupId}
                    : {grant.userIds.length}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setField(
                        'grants',
                        draft.grants.filter((item) => item.groupId !== grant.groupId),
                      )
                    }
                  >
                    {localize('com_ui_company_mailbox_remove_assignment')}
                  </Button>
                </li>
              ))}
            </ul>
            {membersQuery.isError && (
              <p role="alert" className="text-text-secondary text-xs">
                {localize('com_ui_company_mailbox_members_failed')}
              </p>
            )}
            {membersQuery.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void membersQuery.fetchNextPage()}
                disabled={membersQuery.isFetchingNextPage}
              >
                {localize(
                  membersQuery.isFetchingNextPage
                    ? 'com_ui_loading'
                    : 'com_ui_company_mailbox_load_more_members',
                )}
              </Button>
            )}
            {groups.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void groups.fetchNextPage()}
                disabled={groups.isFetchingNextPage}
              >
                {localize(
                  groups.isFetchingNextPage
                    ? 'com_ui_loading'
                    : 'com_ui_company_mailbox_load_more_groups',
                )}
              </Button>
            )}
          </div>
          {editingId && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                aria-label={localize('com_ui_company_mailbox_active')}
                checked={draft.active}
                onCheckedChange={(checked) => setField('active', checked === true)}
              />
              {localize('com_ui_company_mailbox_active')}
            </label>
          )}
          <div className="space-y-1">
            <Label htmlFor="company-mailbox-reason">
              {localize('com_ui_company_mailbox_change_reason')}
            </Label>
            <Input
              id="company-mailbox-reason"
              required
              value={draft.reason}
              onChange={(event) => setField('reason', event.target.value)}
            />
          </div>
          {groups.isError && (
            <p role="alert" className="text-text-secondary text-sm">
              {localize('com_ui_company_mailbox_groups_failed')}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={save.isLoading || groups.isLoading}>
              {save.isLoading ? localize('com_ui_saving') : localize('com_ui_save')}
            </Button>
            <Button type="button" variant="outline" onClick={resetDraft}>
              {localize('com_ui_cancel')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
