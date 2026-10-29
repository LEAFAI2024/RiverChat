import { useEffect, useState } from 'react';
import { Alert, Button } from '@librechat/client';
import { useMutation } from '@tanstack/react-query';
import { MutationKeys, PERSONAL_EMAIL_BINDING_CHANNEL, dataService } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useLocalize } from '~/hooks';

export default function PersonalEmailOwner() {
  const localize = useLocalize();
  const [ownerId, setOwnerId] = useState('');
  const [nextcloudUserId, setNextcloudUserId] = useState('');
  const [username, setUsername] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [result, setResult] = useState<'success' | 'success-refresh' | 'error' | null>(null);
  const [removed, setRemoved] = useState(false);
  function notifyChange() {
    if (typeof BroadcastChannel === 'undefined') {
      setResult('success-refresh');
      return;
    }
    try {
      const channel = new BroadcastChannel(PERSONAL_EMAIL_BINDING_CHANNEL);
      channel.postMessage('changed');
      channel.close();
      setResult('success');
    } catch {
      setResult('success-refresh');
    }
  }
  const mutation = useMutation(dataService.assignPersonalEmailOwner, {
    mutationKey: [MutationKeys.assignPersonalEmailOwner],
    cacheTime: 0,
    onSuccess: () => {
      setRemoved(false);
      notifyChange();
    },
    onError: () => { setRemoved(false); setResult('error'); },
    onSettled: () => setAppPassword(''),
  });
  const removal = useMutation(dataService.removePersonalEmailOwner, {
    mutationKey: [MutationKeys.removePersonalEmailOwner],
    cacheTime: 0,
    onSuccess: () => { setRemoved(true); setConfirmRemoval(false); notifyChange(); },
    onError: () => { setRemoved(true); setResult('error'); },
  });
  useEffect(() => {
    if (mutation.isSuccess || mutation.isError) mutation.reset();
  }, [mutation.isSuccess, mutation.isError, mutation.reset]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null);
    mutation.mutate({ ownerId: ownerId.trim(), nextcloudUserId: nextcloudUserId.trim(), username: username.trim(), appPassword });
  }

  return (
    <form className="border-border-light grid gap-3 rounded-lg border p-4" onSubmit={submit}>
      <h3 className="font-semibold">{localize('com_ui_personal_email_admin_title')}</h3>
      <p className="text-text-secondary text-sm">{localize('com_ui_personal_email_admin_scope')}</p>
      <label className="grid gap-1 text-sm">
        {localize('com_ui_personal_email_admin_owner')}
        <input className="border-border-medium bg-surface-primary rounded-md border px-3 py-2" required value={ownerId} onChange={(event) => { setOwnerId(event.target.value); setConfirmRemoval(false); }} />
      </label>
      <label className="grid gap-1 text-sm">
        {localize('com_ui_personal_email_admin_nc_id')}
        <input className="border-border-medium bg-surface-primary rounded-md border px-3 py-2" required value={nextcloudUserId} onChange={(event) => { setNextcloudUserId(event.target.value); setConfirmRemoval(false); }} />
      </label>
      <label className="grid gap-1 text-sm">
        {localize('com_ui_personal_email_username')}
        <input className="border-border-medium bg-surface-primary rounded-md border px-3 py-2" autoComplete="off" required value={username} onChange={(event) => setUsername(event.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        {localize('com_ui_personal_email_app_password')}
        <input className="border-border-medium bg-surface-primary rounded-md border px-3 py-2" type="password" autoComplete="new-password" required value={appPassword} onChange={(event) => setAppPassword(event.target.value)} />
      </label>
      {result === 'error' && <Alert variant="error">{localize(removed ? 'com_ui_personal_email_admin_remove_failed' : 'com_ui_personal_email_admin_failed')}</Alert>}
      {result === 'success' && <p role="status">{localize(removed ? 'com_ui_personal_email_admin_removed' : 'com_ui_personal_email_admin_saved')}</p>}
      {result === 'success-refresh' && <p role="status">{localize(removed ? 'com_ui_personal_email_admin_removed_refresh' : 'com_ui_personal_email_admin_saved_refresh')}</p>}
      <div><Button type="submit" disabled={mutation.isLoading || removal.isLoading || !ownerId.trim() || !nextcloudUserId.trim() || !username.trim() || !appPassword.trim()}>{localize('com_ui_personal_email_admin_assign')}</Button></div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmRemoval} onChange={(event) => setConfirmRemoval(event.target.checked)} />
        {localize('com_ui_personal_email_admin_remove_confirm')}
      </label>
      <div><Button type="button" variant="outline" disabled={!confirmRemoval || mutation.isLoading || removal.isLoading || !ownerId.trim() || !nextcloudUserId.trim()} onClick={() => { setResult(null); removal.mutate({ ownerId: ownerId.trim(), nextcloudUserId: nextcloudUserId.trim() }); }}>{localize('com_ui_personal_email_admin_remove')}</Button></div>
    </form>
  );
}
