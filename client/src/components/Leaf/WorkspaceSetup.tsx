import { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import type { FormEvent } from 'react';
import type { LeafGroup } from 'librechat-data-provider';
import { Button, Spinner } from '@librechat/client';
import {
  useLeafLifecycle,
  useSelectLeafRoom,
  useOptionalLeafLifecycle,
} from '~/data-provider/Leaf';
import { currentContext } from '~/data-provider/Leaf/context';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from './groupSort';
import EmailSettings from '~/components/Nav/SettingsTabs/Email/EmailSettings';
import WhatsAppConnections from '~/components/Nav/Settings/Connections';

type Step = 'workspace' | 'email' | 'whatsapp' | 'review';
const steps: Step[] = ['workspace', 'email', 'whatsapp', 'review'];
const emptyGroups: LeafGroup[] = [];
const stepLabelKeys = {
  workspace: 'com_ui_rc_setup_step_workspace',
  email: 'com_ui_rc_setup_step_email',
  whatsapp: 'com_ui_rc_setup_step_whatsapp',
  review: 'com_ui_rc_setup_step_review',
} as const;

function isReadyWorkspace(group: LeafGroup): boolean {
  return !!group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED');
}

export default function WorkspaceSetup() {
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();

  if (user?.provider !== 'leaf' || !lifecycle) {
    return <Navigate to="/" replace />;
  }
  return <AccountWorkspaceSetup accountId={lifecycle.accountId} />;
}

function AccountWorkspaceSetup({ accountId }: { accountId: string }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { context, refresh } = useLeafLifecycle(accountId);
  const selectRoom = useSelectLeafRoom(accountId);
  const [step, setStep] = useState<Step>('workspace');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [selectionFailed, setSelectionFailed] = useState(false);
  const [skippedEmail, setSkippedEmail] = useState(false);
  const [skippedWhatsApp, setSkippedWhatsApp] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const initialContextHandled = useRef(false);

  const room = context.data ? currentContext(context.data).room : null;
  const groups = context.data ? currentContext(context.data).groups : emptyGroups;
  const availableGroups = useMemo(
    () => sortLeafGroups(groups.filter(isReadyWorkspace), (group) => group.name || group.groupId),
    [groups],
  );
  const displayName = useCallback(
    (group: LeafGroup) => group.name || localize('com_ui_leaf_group_id', { id: group.groupId }),
    [localize],
  );
  const filteredGroups = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return availableGroups;
    return availableGroups.filter((group) =>
      `${displayName(group)} ${group.groupId}`.toLocaleLowerCase().includes(query),
    );
  }, [availableGroups, displayName, search]);

  useEffect(() => {
    if (step === 'review') headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!context.data || initialContextHandled.current) return;
    initialContextHandled.current = true;
    if (room?.state === 'READY') navigate('/assistant', { replace: true });
  }, [context.data, navigate, room?.state]);

  const submitWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSelectionFailed(false);
    if (!online || !selectedId || selectRoom.isLoading) return;
    try {
      const savedRoom = await selectRoom.mutateAsync({
        type: 'single',
        groupIds: [selectedId],
      });
      if (
        savedRoom.type !== 'single' ||
        savedRoom.state !== 'READY' ||
        savedRoom.groupIds.length !== 1 ||
        savedRoom.groupIds[0] !== selectedId
      ) {
        setSelectionFailed(true);
        return;
      }
      setStep('email');
    } catch {
      setSelectionFailed(true);
    }
  };

  const selectedGroup = availableGroups.find((group) => group.groupId === selectedId);
  const displayError = context.isError || refresh.error || selectionFailed;
  const reviewWorkspaceName = selectedGroup
    ? displayName(selectedGroup)
    : localize('com_ui_rc_setup_workspace_saved');

  return (
    <main className="bg-surface-secondary text-text-primary min-h-screen overflow-y-auto">
      <div className="mx-auto grid min-h-screen max-w-6xl lg:grid-cols-[0.85fr_1.15fr]">
        <section className="bg-surface-inverted text-text-inverted flex flex-col justify-between px-6 py-8 sm:px-10 sm:py-12 lg:px-14">
          <div className="text-xl font-semibold tracking-tight">
            {localize('com_ui_rc_setup_brand')}
          </div>
          <div className="max-w-md py-12 lg:py-0">
            <p className="mb-5 text-sm opacity-75">{localize('com_ui_rc_setup_eyebrow')}</p>
            <h1 className="text-4xl leading-tight font-semibold tracking-tight sm:text-5xl">
              {localize('com_ui_rc_setup_title')}
            </h1>
            <p className="mt-5 max-w-sm text-base leading-7 opacity-80">
              {localize('com_ui_rc_setup_intro')}
            </p>
            <ol className="mt-10 space-y-4" aria-label={localize('com_ui_rc_setup_progress')}>
              {steps.map((item, index) => {
                const complete = index < steps.indexOf(step);
                const isCurrent = step === item;
                return (
                  <li
                    key={item}
                    aria-current={isCurrent ? 'step' : undefined}
                    className="flex items-center gap-3 text-sm"
                  >
                    <span className="flex size-8 items-center justify-center rounded-full border border-current">
                      {complete ? '✓' : index + 1}
                    </span>
                    <span>{localize(stepLabelKeys[item])}</span>
                  </li>
                );
              })}
            </ol>
          </div>
          <p className="text-sm opacity-70">{user?.email}</p>
        </section>

        <section className="flex min-h-full items-center justify-center px-5 py-8 sm:px-10 sm:py-12">
          <div className="w-full max-w-xl">
            {(() => {
              switch (step) {
                case 'workspace':
                  return (
                    <form aria-labelledby="workspace-setup-heading" onSubmit={submitWorkspace}>
                      <p className="text-status-success text-sm font-medium">
                        {localize('com_ui_rc_setup_step_count', {
                          current: 1,
                          total: steps.length,
                        })}
                      </p>
                      <h2
                        id="workspace-setup-heading"
                        className="mt-3 text-3xl font-semibold tracking-tight"
                      >
                        {localize('com_ui_rc_setup_workspace_heading')}
                      </h2>
                      <p className="text-text-secondary mt-3 text-base leading-7">
                        {localize('com_ui_rc_setup_workspace_description')}
                      </p>

                      {(context.isLoading || context.locked) && (
                        <div role="status" className="mt-8 flex items-center gap-3">
                          <Spinner />
                          <span>{localize('com_ui_rc_setup_loading')}</span>
                        </div>
                      )}

                      {context.isError && (
                        <div role="alert" className="mt-8 space-y-4">
                          <p>{localize('com_ui_rc_setup_load_failed')}</p>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void context.refetch()}
                          >
                            {localize('com_ui_leaf_retry')}
                          </Button>
                        </div>
                      )}

                      {context.data && availableGroups.length > 0 && (
                        <fieldset className="mt-8 space-y-4" disabled={selectRoom.isLoading}>
                          <legend className="mb-2 text-base font-medium">
                            {localize('com_ui_rc_setup_choose_workspace')}
                          </legend>
                          <label htmlFor="workspace-search" className="sr-only">
                            {localize('com_ui_rc_setup_search_workspace')}
                          </label>
                          <input
                            id="workspace-search"
                            type="search"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder={localize('com_ui_rc_setup_search_workspace')}
                            className="border-border-medium bg-surface-primary focus-visible:ring-text-primary w-full rounded-lg border px-4 py-3 text-base focus-visible:ring-2 focus-visible:outline-none"
                          />
                          <div className="border-border-medium bg-surface-primary max-h-[min(46vh,25rem)] overflow-y-auto rounded-lg border p-2">
                            {filteredGroups.length > 0 ? (
                              filteredGroups.map((group) => (
                                <label
                                  key={group.groupId}
                                  className="hover:bg-surface-hover flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-3 py-2"
                                >
                                  <input
                                    type="radio"
                                    name="workspace"
                                    value={group.groupId}
                                    checked={selectedId === group.groupId}
                                    onChange={() => setSelectedId(group.groupId)}
                                    className="accent-status-success size-4"
                                  />
                                  <span className="min-w-0 break-words">{displayName(group)}</span>
                                </label>
                              ))
                            ) : (
                              <p role="status" className="p-4 text-sm">
                                {localize('com_ui_rc_setup_no_search_match')}
                              </p>
                            )}
                          </div>
                          <p className="text-text-secondary text-sm leading-6">
                            {localize('com_ui_rc_setup_workspace_source')}
                          </p>
                        </fieldset>
                      )}

                      {context.data && availableGroups.length === 0 && (
                        <div
                          role="status"
                          className="border-border-medium bg-surface-primary mt-8 space-y-3 rounded-lg border p-5"
                        >
                          <h3 className="font-semibold">
                            {localize('com_ui_rc_setup_no_workspace_title')}
                          </h3>
                          <p className="text-text-secondary text-sm leading-6">
                            {localize('com_ui_rc_setup_no_workspace_body')}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!online || refresh.isRefreshing}
                            onClick={() =>
                              void refresh.refresh('manual').catch(() => {
                                /* The refresh hook exposes its failure state on this page. */
                              })
                            }
                          >
                            {localize(
                              refresh.isRefreshing ? 'com_ui_leaf_refreshing' : 'com_ui_leaf_retry',
                            )}
                          </Button>
                        </div>
                      )}

                      {!online && (
                        <p role="status" className="mt-5 text-sm">
                          {localize('com_ui_rc_setup_offline')}
                        </p>
                      )}
                      {displayError && !context.isError && (
                        <p role="alert" className="mt-5 text-sm">
                          {localize('com_ui_rc_setup_save_failed')}
                        </p>
                      )}

                      <div className="mt-8 flex justify-end">
                        <Button
                          type="submit"
                          disabled={!selectedGroup || selectRoom.isLoading || !online}
                        >
                          {selectRoom.isLoading
                            ? localize('com_ui_rc_setup_saving')
                            : localize('com_ui_rc_setup_continue')}
                        </Button>
                      </div>
                    </form>
                  );
                case 'email':
                  return (
                    <section aria-labelledby="email-setup-heading">
                      <p className="text-status-success text-sm font-medium">
                        {localize('com_ui_rc_setup_step_count', { current: 2, total: 4 })}
                      </p>
                      <h2
                        id="email-setup-heading"
                        className="mt-3 text-3xl font-semibold tracking-tight"
                      >
                        {localize('com_ui_rc_setup_email_heading')}
                      </h2>
                      <p className="text-text-secondary mt-3 text-base leading-7">
                        {localize('com_ui_rc_setup_email_description')}
                      </p>
                      <div className="border-border-light bg-surface-primary mt-6 max-h-[52vh] overflow-y-auto rounded-xl border p-5">
                        <EmailSettings />
                      </div>
                      <div className="mt-6 flex flex-wrap justify-between gap-3">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setStep('workspace')}
                        >
                          {localize('com_ui_rc_setup_previous')}
                        </Button>
                        <div className="flex flex-wrap gap-3">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setSkippedEmail(true);
                              setStep('whatsapp');
                            }}
                          >
                            {localize('com_ui_rc_setup_skip')}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => {
                              setSkippedEmail(false);
                              setStep('whatsapp');
                            }}
                          >
                            {localize('com_ui_rc_setup_continue')}
                          </Button>
                        </div>
                      </div>
                    </section>
                  );
                case 'whatsapp':
                  return (
                    <section aria-labelledby="whatsapp-setup-heading">
                      <p className="text-status-success text-sm font-medium">
                        {localize('com_ui_rc_setup_step_count', { current: 3, total: 4 })}
                      </p>
                      <h2
                        id="whatsapp-setup-heading"
                        className="mt-3 text-3xl font-semibold tracking-tight"
                      >
                        {localize('com_ui_rc_setup_whatsapp_heading')}
                      </h2>
                      <p className="text-text-secondary mt-3 text-base leading-7">
                        {localize('com_ui_rc_setup_whatsapp_description')}
                      </p>
                      <div className="border-border-light bg-surface-primary mt-6 max-h-[52vh] overflow-y-auto rounded-xl border p-5">
                        <WhatsAppConnections />
                      </div>
                      <div className="mt-6 flex flex-wrap justify-between gap-3">
                        <Button type="button" variant="outline" onClick={() => setStep('email')}>
                          {localize('com_ui_rc_setup_previous')}
                        </Button>
                        <div className="flex flex-wrap gap-3">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setSkippedWhatsApp(true);
                              setStep('review');
                            }}
                          >
                            {localize('com_ui_rc_setup_skip')}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => {
                              setSkippedWhatsApp(false);
                              setStep('review');
                            }}
                          >
                            {localize('com_ui_rc_setup_continue')}
                          </Button>
                        </div>
                      </div>
                    </section>
                  );
                default:
                  return (
                    <div aria-labelledby="workspace-review-heading">
                      <p className="text-status-success text-sm font-medium">
                        {localize('com_ui_rc_setup_step_count', {
                          current: 4,
                          total: 4,
                        })}
                      </p>
                      <h2
                        id="workspace-review-heading"
                        ref={headingRef}
                        tabIndex={-1}
                        className="mt-3 text-3xl font-semibold tracking-tight focus:outline-none"
                      >
                        {localize('com_ui_rc_setup_review_heading')}
                      </h2>
                      <p className="text-text-secondary mt-3 text-base leading-7">
                        {localize('com_ui_rc_setup_review_description')}
                      </p>
                      <div className="bg-surface-primary mt-8 rounded-lg p-5">
                        <p className="text-text-secondary text-sm">
                          {localize('com_ui_rc_setup_workspace_label')}
                        </p>
                        <p className="mt-2 text-xl font-semibold">{reviewWorkspaceName}</p>
                      </div>
                      <ul className="text-text-secondary mt-6 space-y-2 text-sm leading-6">
                        <li>
                          {localize('com_ui_rc_setup_email_summary', {
                            status: localize(
                              skippedEmail
                                ? 'com_ui_rc_setup_deferred'
                                : 'com_ui_rc_setup_reviewed',
                            ),
                          })}
                        </li>
                        <li>
                          {localize('com_ui_rc_setup_whatsapp_summary', {
                            status: localize(
                              skippedWhatsApp
                                ? 'com_ui_rc_setup_deferred'
                                : 'com_ui_rc_setup_reviewed',
                            ),
                          })}
                        </li>
                      </ul>
                      <div className="mt-8 flex flex-wrap justify-between gap-3">
                        <Button type="button" variant="outline" onClick={() => setStep('whatsapp')}>
                          {localize('com_ui_rc_setup_review_setup')}
                        </Button>
                        <Button
                          type="button"
                          onClick={() => navigate('/assistant', { replace: true })}
                        >
                          {localize('com_ui_rc_setup_enter')}
                        </Button>
                      </div>
                    </div>
                  );
              }
            })()}
          </div>
        </section>
      </div>
    </main>
  );
}
