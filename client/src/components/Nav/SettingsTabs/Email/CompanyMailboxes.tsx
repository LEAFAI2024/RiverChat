import { useState } from 'react';
import { Button, useToastContext } from '@librechat/client';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CompanyMailboxInput, CompanyMailboxSummary } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import CompanyMailboxForm from './CompanyMailboxForm';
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
  const list = useQuery([QueryKeys.adminCompanyMailboxes], dataService.listAdminCompanyMailboxes, {
    retry: false,
  });

  const resetDraft = () => {
    setDraft(null);
    setEditingId(null);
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

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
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

  return (
    <div className="space-y-3">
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
        <ul className="grid gap-3 md:grid-cols-2">
          {list.data?.mailboxes.length ? (
            list.data.mailboxes.map((mailbox) => (
              <li key={mailbox.id}>
                <article className="border-border-light flex h-full flex-col justify-between gap-4 rounded-lg border p-4">
                  <div className="space-y-1">
                    <h4 className="text-text-primary text-sm font-medium">{mailbox.displayName}</h4>
                    <p className="text-text-secondary text-sm">{mailbox.emailAddress}</p>
                    <p className="text-text-secondary text-xs">
                      {localize('com_ui_company_mailbox_grant_count', {
                        0: mailbox.grants.reduce((count, grant) => count + grant.userIds.length, 0),
                      })}
                    </p>
                    <p className="text-text-secondary text-xs">
                      {localize(
                        mailbox.connectionVerified
                          ? 'com_ui_company_mailbox_connection_verified'
                          : 'com_ui_company_mailbox_reconnect_required',
                      )}
                      {!mailbox.active ? ` · ${localize('com_ui_company_mailbox_inactive')}` : ''}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => beginEdit(mailbox)}>
                    {localize('com_ui_edit')}
                  </Button>
                </article>
              </li>
            ))
          ) : (
            <li className="text-text-secondary rounded-lg border border-dashed p-4 text-sm">
              {localize('com_ui_company_mailbox_empty')}
            </li>
          )}
        </ul>
      )}

      {draft ? (
        <CompanyMailboxForm
          draft={draft}
          editing={editingId !== null}
          isSaving={save.isLoading}
          onChange={setField}
          onSubmit={handleSubmit}
          onCancel={resetDraft}
        />
      ) : (
        <Button variant="outline" size="sm" onClick={() => setDraft(emptyDraft())}>
          {localize('com_ui_company_mailbox_add')}
        </Button>
      )}
    </div>
  );
}
