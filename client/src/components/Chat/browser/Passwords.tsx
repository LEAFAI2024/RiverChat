import { useEffect, useId, useRef, useState } from 'react';
import { KeyRound, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@librechat/client';
import type { BrowserPasswordCredentialSummary } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';

export type PasswordDraftRequest = {
  requestId: number;
  site: string;
  credentialId?: string;
};

type Props = {
  userId?: string;
  conversationId: string;
  entries: BrowserPasswordCredentialSummary[];
  loading: boolean;
  loadFailed: boolean;
  draftRequest?: PasswordDraftRequest;
};

type SaveInput = { id?: string; site: string; username: string };
type PasswordErrorKey = Extract<TranslationKeys, `com_ui_browser_password_${string}`>;

function responseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = Reflect.get(error, 'response');
  if (!response || typeof response !== 'object' || !('data' in response)) return undefined;
  const data = Reflect.get(response, 'data');
  if (!data || typeof data !== 'object' || !('code' in data)) return undefined;
  const code = Reflect.get(data, 'code');
  return typeof code === 'string' ? code : undefined;
}

export function PasswordsPanel({
  userId,
  conversationId,
  entries,
  loading,
  loadFailed,
  draftRequest,
}: Props) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const secretInput = useRef<HTMLInputElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);
  const siteExampleId = useId();
  const passwordErrorId = useId();
  const secretForRequest = useRef<string>();
  const consumedDraftId = useRef<number>();
  const [credentialId, setCredentialId] = useState<string>();
  const [site, setSite] = useState('');
  const [username, setUsername] = useState('');
  const [errorCode, setErrorCode] = useState<PasswordErrorKey>();
  const [deleteTarget, setDeleteTarget] = useState<BrowserPasswordCredentialSummary>();
  const [deleteFailed, setDeleteFailed] = useState(false);

  const saveMutation = useMutation<void, unknown, SaveInput>({
    mutationKey: [MutationKeys.browserPasswordCredentialSave],
    mutationFn: async (input) => {
      const password = secretForRequest.current;
      try {
        if (input.id) {
          try {
            await dataService.updateBrowserPassword(input.id, {
              site: input.site,
              username: input.username,
              conversationId,
              ...(password ? { password } : {}),
            });
          } catch (error) {
            throw new Error(responseCode(error) ?? 'BROWSER_PASSWORD_SAVE_FAILED');
          }
        } else {
          if (!password) throw new Error('BROWSER_PASSWORD_INPUT_INVALID');
          try {
            await dataService.createBrowserPassword({
              site: input.site,
              username: input.username,
              password,
              conversationId,
            });
          } catch (error) {
            throw new Error(responseCode(error) ?? 'BROWSER_PASSWORD_SAVE_FAILED');
          }
        }
      } finally {
        secretForRequest.current = undefined;
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [QueryKeys.browserPasswords, userId] });
      setCredentialId(undefined);
      setSite('');
      setUsername('');
      setErrorCode(undefined);
      clearPasswordInputs();
    },
    onError: (error) => {
      secretForRequest.current = undefined;
      clearPasswordInputs();
      const code = responseCode(error) ?? (error instanceof Error ? error.message : undefined);
      const key: PasswordErrorKey =
        code === 'BROWSER_PASSWORD_DUPLICATE'
          ? 'com_ui_browser_password_duplicate'
          : code === 'BROWSER_PASSWORD_REQUIRED_FOR_SITE_CHANGE'
            ? 'com_ui_browser_password_site_change_requires_password'
            : code === 'BROWSER_PASSWORD_INPUT_INVALID'
              ? 'com_ui_browser_password_site_invalid'
              : 'com_ui_browser_password_save_error';
      setErrorCode(key);
    },
    onSettled: () => {
      secretForRequest.current = undefined;
      clearPasswordInputs();
    },
  });

  function clearPasswordInputs() {
    if (secretInput.current) secretInput.current.value = '';
    if (confirmationInput.current) confirmationInput.current.value = '';
  }

  const deleteMutation = useMutation<void, unknown, string>({
    mutationKey: [MutationKeys.browserPasswordCredentialDelete],
    mutationFn: (id) => dataService.deleteBrowserPassword(id, conversationId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [QueryKeys.browserPasswords, userId] });
      if (credentialId === deleteTarget?.id) {
        setCredentialId(undefined);
        setSite('');
        setUsername('');
        clearPasswordInputs();
        secretForRequest.current = undefined;
      }
      setDeleteTarget(undefined);
      setDeleteFailed(false);
    },
    onError: () => setDeleteFailed(true),
  });

  useEffect(() => {
    if (!draftRequest || consumedDraftId.current === draftRequest.requestId || loading) return;
    consumedDraftId.current = draftRequest.requestId;
    const existing = draftRequest.credentialId
      ? entries.find((entry) => entry.id === draftRequest.credentialId)
      : undefined;
    setCredentialId(existing?.id);
    setSite(existing?.hostname ?? draftRequest.site);
    setUsername(existing?.username ?? '');
    setErrorCode(undefined);
    clearPasswordInputs();
  }, [draftRequest, entries, loading]);

  const resetForm = () => {
    setCredentialId(undefined);
    setSite('');
    setUsername('');
    setErrorCode(undefined);
    clearPasswordInputs();
    secretForRequest.current = undefined;
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveMutation.isLoading) return;
    const password = secretInput.current?.value ?? '';
    if (!credentialId && !password) {
      setErrorCode('com_ui_browser_password_password_required');
      return;
    }
    if (password !== (confirmationInput.current?.value ?? '')) {
      setErrorCode('com_ui_browser_password_mismatch');
      confirmationInput.current?.focus();
      return;
    }
    secretForRequest.current = password || undefined;
    clearPasswordInputs();
    setErrorCode(undefined);
    saveMutation.mutate({
      ...(credentialId ? { id: credentialId } : {}),
      site,
      username,
    });
  };

  const editing = credentialId != null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
      <form onSubmit={submit} autoComplete="off" className="flex flex-col gap-3">
        <h4 className="text-text-primary text-sm font-semibold">
          {localize(editing ? 'com_ui_browser_password_edit' : 'com_ui_browser_password_add')}
        </h4>
        <label className="flex flex-col gap-1 text-xs">
          <span>{localize('com_ui_browser_password_site')}</span>
          <input
            type="text"
            required
            maxLength={2048}
            value={site}
            onChange={(event) => setSite(event.target.value)}
            placeholder={localize('com_ui_browser_password_site_placeholder')}
            aria-describedby={siteExampleId}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-2 py-2 text-sm"
          />
        </label>
        <p id={siteExampleId} className="text-text-secondary text-xs">
          {localize('com_ui_browser_password_site_example')}
        </p>
        <label className="flex flex-col gap-1 text-xs">
          <span>{localize('com_ui_browser_password_username')}</span>
          <input
            type="text"
            required
            maxLength={256}
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-2 py-2 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span>{localize('com_ui_browser_password_password')}</span>
          <input
            ref={secretInput}
            type="password"
            required={!editing}
            maxLength={2048}
            autoComplete="new-password"
            placeholder={editing ? localize('com_ui_browser_password_keep_existing') : undefined}
            aria-label={localize('com_ui_browser_password_password')}
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-2 py-2 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span>{localize('com_ui_browser_password_confirm')}</span>
          <input
            ref={confirmationInput}
            type="password"
            required={!editing}
            maxLength={2048}
            autoComplete="new-password"
            aria-invalid={errorCode === 'com_ui_browser_password_mismatch'}
            aria-describedby={
              errorCode === 'com_ui_browser_password_mismatch' ? passwordErrorId : undefined
            }
            className="border-border-medium bg-surface-primary text-text-primary rounded-md border px-2 py-2 text-sm"
          />
        </label>
        <p className="text-text-secondary text-xs" role="note">
          {localize('com_ui_browser_password_security_note')}
        </p>
        {errorCode && (
          <p id={passwordErrorId} className="text-status-error text-xs" role="alert">
            {localize(errorCode)}
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={saveMutation.isLoading || !site.trim() || !username.trim()}
            className="bg-surface-secondary hover:bg-surface-hover text-text-primary inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm disabled:opacity-50"
          >
            <Plus size={15} />
            {localize(
              saveMutation.isLoading
                ? 'com_ui_browser_password_saving'
                : 'com_ui_browser_password_save',
            )}
          </button>
          {editing && (
            <button
              type="button"
              onClick={resetForm}
              disabled={saveMutation.isLoading}
              className="text-text-secondary inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm"
            >
              <X size={15} />
              {localize('com_ui_browser_password_cancel_edit')}
            </button>
          )}
        </div>
      </form>

      <div className="border-border-light border-t pt-3">
        <h4 className="text-text-primary mb-2 text-sm font-semibold">
          {localize('com_ui_browser_password_saved')}
        </h4>
        {loading ? (
          <p className="text-text-secondary text-sm" role="status">
            {localize('com_ui_browser_password_loading')}
          </p>
        ) : loadFailed ? (
          <p className="text-status-error text-sm" role="alert">
            {localize('com_ui_browser_password_load_error')}
          </p>
        ) : entries.length === 0 ? (
          <p className="text-text-secondary text-sm">{localize('com_ui_browser_password_empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="border-border-light bg-surface-primary flex items-start gap-2 rounded-md border p-2"
              >
                <KeyRound className="text-text-secondary mt-0.5 shrink-0" size={15} />
                <div className="min-w-0 flex-1">
                  <p className="text-text-primary truncate text-sm font-medium">{entry.hostname}</p>
                  <p className="text-text-secondary truncate text-xs">{entry.username}</p>
                  <p
                    className="text-text-secondary text-xs"
                    aria-label={localize('com_ui_browser_password_masked')}
                  >
                    ••••••••
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={localize('com_ui_browser_password_edit_entry', {
                    site: entry.hostname,
                  })}
                  title={localize('com_ui_browser_password_edit_entry', {
                    site: entry.hostname,
                  })}
                  onClick={() => {
                    setCredentialId(entry.id);
                    setSite(entry.hostname);
                    setUsername(entry.username);
                    setErrorCode(undefined);
                    clearPasswordInputs();
                  }}
                  className="text-text-secondary rounded p-1"
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  aria-label={localize('com_ui_browser_password_delete_entry', {
                    site: entry.hostname,
                  })}
                  title={localize('com_ui_browser_password_delete_entry', {
                    site: entry.hostname,
                  })}
                  onClick={() => {
                    setDeleteFailed(false);
                    setDeleteTarget(entry);
                  }}
                  className="text-status-error rounded p-1"
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <AlertDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(undefined);
            setDeleteFailed(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{localize('com_ui_browser_password_delete_title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {localize('com_ui_browser_password_delete_description', {
                site: deleteTarget?.hostname ?? '',
              })}
            </AlertDialogDescription>
            {deleteFailed && (
              <p className="text-status-error text-sm" role="alert">
                {localize('com_ui_browser_password_delete_error')}
              </p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isLoading}>
              {localize('com_ui_cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!deleteTarget || deleteMutation.isLoading}
              onClick={(event) => {
                event.preventDefault();
                if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
              }}
            >
              {localize('com_ui_delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
