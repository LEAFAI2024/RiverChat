import { useState } from 'react';
import { dataService } from 'librechat-data-provider';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button, Checkbox, Input, Label } from '@librechat/client';
import type { CompanyMailboxGrant, CompanyMailboxInput } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useLocalize } from '~/hooks';

type Draft = Omit<CompanyMailboxInput, 'reason'> & { reason: string; active: boolean };

interface CompanyMailboxFormProps {
  draft: Draft;
  editing: boolean;
  isSaving: boolean;
  onChange: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

export default function CompanyMailboxForm({
  draft,
  editing,
  isSaving,
  onChange,
  onSubmit,
  onCancel,
}: CompanyMailboxFormProps) {
  const localize = useLocalize();
  const [groupId, setGroupId] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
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
  const credentialAutoComplete = editing ? 'current-password' : 'new-password';

  const addGrant = () => {
    if (!groupId || selectedUserIds.length === 0) return;
    const next: CompanyMailboxGrant = { groupId, userIds: selectedUserIds };
    onChange('grants', [...draft.grants.filter((grant) => grant.groupId !== groupId), next]);
    setGroupId('');
    setSelectedUserIds([]);
  };

  return (
    <form className="border-border-light space-y-4 rounded-xl border p-4" onSubmit={onSubmit}>
      <div>
        <h4 className="text-text-primary text-sm font-medium">
          {localize(editing ? 'com_ui_edit' : 'com_ui_company_mailbox_add')}
        </h4>
        <p className="text-text-secondary mt-1 text-xs">
          {localize('com_ui_company_mailbox_roundcube_verification')}
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-text-secondary text-xs font-medium uppercase">
          {localize('com_ui_email_company_scope_title')}
        </legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ['displayName', 'com_ui_company_mailbox_display_name', 'text'],
              ['emailAddress', 'com_ui_company_mailbox_email', 'email'],
              ['authSecret', 'com_ui_company_mailbox_secret', 'password'],
            ] as const
          ).map(([key, label, type]) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`company-mailbox-${key}`}>{localize(label)}</Label>
              <Input
                id={`company-mailbox-${key}`}
                type={type}
                required={key !== 'authSecret' || !editing}
                autoComplete={key === 'authSecret' ? credentialAutoComplete : 'off'}
                value={draft[key]}
                onChange={(event) => onChange(key, event.target.value as Draft[typeof key])}
              />
            </div>
          ))}
        </div>
        <details className="border-border-light rounded-md border p-3">
          <summary className="text-text-primary cursor-pointer text-sm font-medium">
            {localize('com_ui_company_mailbox_advanced')}
          </summary>
          <div className="mt-3 space-y-1.5">
            <Label htmlFor="company-mailbox-authUsername">
              {localize('com_ui_company_mailbox_login_username')}
            </Label>
            <Input
              id="company-mailbox-authUsername"
              type="text"
              autoComplete="off"
              value={draft.authUsername}
              onChange={(event) => onChange('authUsername', event.target.value)}
            />
            <p className="text-text-secondary text-xs">
              {localize('com_ui_company_mailbox_login_username_hint')}
            </p>
          </div>
        </details>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-text-secondary text-xs font-medium uppercase">
          {localize('com_ui_company_mailbox_assign_group')}
        </legend>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 space-y-1.5">
            <Label htmlFor="company-mailbox-group">
              {localize('com_ui_company_mailbox_assign_group')}
            </Label>
            <select
              id="company-mailbox-group"
              className="border-border-medium bg-surface-primary w-full rounded-md border px-3 py-2 text-sm"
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
          </div>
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

        {groups.isLoading && (
          <p role="status" className="text-text-secondary text-xs">
            {localize('com_ui_loading')}
          </p>
        )}
        {groupId && membersQuery.isLoading && (
          <p role="status" className="text-text-secondary text-xs">
            {localize('com_ui_loading')}
          </p>
        )}
        {!groups.isLoading && (!groupId || !membersQuery.isLoading) && (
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

        <ul className="space-y-1">
          {draft.grants.map((grant) => (
            <li key={grant.groupId} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-text-secondary">
                {groupOptions.find((group) => group.id === grant.groupId)?.name ?? grant.groupId}
                {': '}
                {grant.userIds.length}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChange(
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
        {groups.isError && (
          <p role="alert" className="text-text-secondary text-sm">
            {localize('com_ui_company_mailbox_groups_failed')}
          </p>
        )}
      </fieldset>

      {editing && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            aria-label={localize('com_ui_company_mailbox_active')}
            checked={draft.active}
            onCheckedChange={(checked) => onChange('active', checked === true)}
          />
          {localize('com_ui_company_mailbox_active')}
        </label>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="company-mailbox-reason">
          {localize('com_ui_company_mailbox_change_reason')}
        </Label>
        <Input
          id="company-mailbox-reason"
          required
          value={draft.reason}
          onChange={(event) => onChange('reason', event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={isSaving}>
          {localize(isSaving ? 'com_ui_saving' : 'com_ui_save')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {localize('com_ui_cancel')}
        </Button>
      </div>
    </form>
  );
}
