import { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { isAxiosError } from 'axios';
import { Button, Spinner } from '@librechat/client';
import { Navigate, useNavigate } from 'react-router-dom';
import type { FormEvent } from 'react';
import {
  useLeafLifecycle,
  useSelectLeafRoom,
  useOptionalLeafLifecycle,
} from '~/data-provider/Leaf';
import { useAvailableRiverChatProjects } from '~/data-provider/Leaf/availableProjects';
import { useCompleteLeafWorkspaceSetup } from '~/data-provider/Leaf/onboarding';
import EmailSettings from '~/components/Nav/SettingsTabs/Email/EmailSettings';
import useLocalize, { type TranslationKeys } from '~/hooks/useLocalize';
import WhatsAppConnections from '~/components/Nav/Settings/Connections';
import { currentContext } from '~/data-provider/Leaf/context';
import { useAuthContext } from '~/hooks/AuthContext';
import { sortLeafGroups } from './groupSort';

type Step = 'workspace' | 'email' | 'whatsapp' | 'review';
const steps: Step[] = ['workspace', 'email', 'whatsapp', 'review'];
const stepLabelKeys = {
  workspace: 'com_ui_rc_setup_step_workspace',
  email: 'com_ui_rc_setup_step_email',
  whatsapp: 'com_ui_rc_setup_step_whatsapp',
  review: 'com_ui_rc_setup_step_review',
} as const;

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
  const { user, logout } = useAuthContext();
  const { context } = useLeafLifecycle(accountId);
  const selectRoom = useSelectLeafRoom(accountId);
  const completeSetup = useCompleteLeafWorkspaceSetup();
  const projects = useAvailableRiverChatProjects(accountId, !!context.data && !context.locked);
  const [step, setStep] = useState<Step>('workspace');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [selectionFailed, setSelectionFailed] = useState(false);
  const [completionFailed, setCompletionFailed] = useState(false);
  const [skippedEmail, setSkippedEmail] = useState(false);
  const [skippedWhatsApp, setSkippedWhatsApp] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const room = context.data ? currentContext(context.data).room : null;
  const availableProjects = useMemo(
    () => sortLeafGroups(projects.data ?? [], (project) => project.name.trim() || project.groupId),
    [projects.data],
  );
  const displayName = useCallback(
    (project: (typeof availableProjects)[number]) => project.name.trim() || project.groupId,
    [],
  );
  const filteredGroups = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return availableProjects;
    return availableProjects.filter((project) =>
      `${displayName(project)} ${project.groupId}`.toLocaleLowerCase().includes(query),
    );
  }, [availableProjects, displayName, search]);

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
    if (
      selectedId ||
      room?.state !== 'READY' ||
      room.type !== 'single' ||
      room.groupIds.length !== 1
    ) {
      return;
    }
    setSelectedId(room.groupIds[0]);
  }, [room, selectedId]);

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

  const enterRiverChat = async () => {
    setCompletionFailed(false);
    try {
      await completeSetup.mutateAsync();
      navigate('/assistant', { replace: true });
    } catch {
      setCompletionFailed(true);
    }
  };

  const selectedProject = availableProjects.find((project) => project.groupId === selectedId);
  const sessionRejected = [context.error, projects.error].some(
    (error) =>
      isAxiosError<{ error_code?: string }>(error) &&
      (error.response?.status === 401 ||
        ['SESSION_INVALID', 'AUTH_REAUTH_REQUIRED'].includes(
          error.response?.data?.error_code ?? '',
        )),
  );
  let projectsErrorActionLabel: TranslationKeys = 'com_ui_rc_setup_retry';
  if (sessionRejected) projectsErrorActionLabel = 'com_ui_leaf_reauth_action';
  else if (projects.isFetching || context.isFetching)
    projectsErrorActionLabel = 'com_ui_leaf_refreshing';
  const reviewWorkspaceName = selectedProject
    ? displayName(selectedProject)
    : localize('com_ui_rc_setup_workspace_saved');

  return (
    <main className="bg-surface-secondary text-text-primary min-h-dvh">
      <div className="mx-auto grid min-h-dvh max-w-7xl lg:grid-cols-[0.8fr_1.2fr]">
        <section className="border-status-info-border bg-status-info-subtle flex flex-col border-b px-5 py-4 sm:px-8 lg:justify-between lg:border-r lg:border-b-0 lg:px-12 lg:py-10">
          <div className="flex items-center gap-3 text-lg font-semibold tracking-tight">
            <img src="/assets/leaf-logo.png" alt="" className="h-8 w-auto" />
            <span>{localize('com_ui_rc_setup_brand')}</span>
          </div>
          <div className="max-w-md lg:py-10">
            <p className="text-status-info mb-3 hidden text-sm font-medium lg:block">
              {localize('com_ui_rc_setup_eyebrow')}
            </p>
            <h1 className="mt-4 hidden text-4xl leading-tight font-semibold tracking-tight lg:block lg:text-5xl">
              {localize('com_ui_rc_setup_title')}
            </h1>
            <p className="text-text-secondary mt-4 hidden max-w-sm text-base leading-7 lg:block">
              {localize('com_ui_rc_setup_intro')}
            </p>
            <ol
              className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:text-sm lg:mt-10 lg:block lg:space-y-4"
              aria-label={localize('com_ui_rc_setup_progress')}
            >
              {steps.map((item, index) => {
                const complete = index < steps.indexOf(step);
                const isCurrent = step === item;
                return (
                  <li
                    key={item}
                    aria-current={isCurrent ? 'step' : undefined}
                    className="text-text-primary flex min-w-0 items-center gap-2 lg:gap-3 lg:text-sm"
                  >
                    <span className="text-status-info border-status-info-border flex size-7 shrink-0 items-center justify-center rounded-full border lg:size-8">
                      {complete ? '✓' : index + 1}
                    </span>
                    <span>{localize(stepLabelKeys[item])}</span>
                  </li>
                );
              })}
            </ol>
          </div>
          <p className="text-text-secondary mt-3 hidden text-sm break-all lg:block">
            {user?.email}
          </p>
        </section>

        <section className="flex items-start justify-center px-5 py-6 sm:px-8 sm:py-10 lg:min-h-dvh lg:items-center lg:px-12 lg:py-10">
          <div className="w-full max-w-2xl">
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

                      {(context.isLoading || context.locked || projects.isLoading) && (
                        <div role="status" className="mt-8 flex items-center gap-3">
                          <Spinner />
                          <span>{localize('com_ui_rc_setup_loading')}</span>
                        </div>
                      )}

                      {(context.isError || projects.isError) && (
                        <div role="alert" className="mt-8 space-y-4">
                          <p>
                            {localize(
                              sessionRejected
                                ? 'com_ui_rc_setup_session_expired'
                                : 'com_ui_rc_setup_projects_unavailable',
                            )}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={
                              !sessionRejected &&
                              (!online || projects.isFetching || context.isFetching)
                            }
                            onClick={() => {
                              if (sessionRejected) void logout('/login');
                              else if (context.isError) void context.refetch();
                              else void projects.refetch();
                            }}
                          >
                            {localize(projectsErrorActionLabel)}
                          </Button>
                        </div>
                      )}

                      {projects.data && projects.data.length > 0 && !projects.isError && (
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
                          <div className="border-border-medium bg-surface-primary max-h-[min(46dvh,25rem)] overflow-y-auto rounded-lg border p-2">
                            {filteredGroups.length > 0 ? (
                              filteredGroups.map((project) => (
                                <label
                                  key={project.groupId}
                                  className="hover:bg-surface-hover flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-3 py-2"
                                >
                                  <input
                                    type="radio"
                                    name="workspace"
                                    value={project.groupId}
                                    checked={selectedId === project.groupId}
                                    onChange={() => setSelectedId(project.groupId)}
                                    className="accent-status-success size-4"
                                  />
                                  <span className="min-w-0 break-words">
                                    {displayName(project)}
                                  </span>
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

                      {projects.data && projects.data.length === 0 && !projects.isError && (
                        <div
                          role="status"
                          className="border-border-medium bg-surface-primary mt-8 space-y-3 rounded-lg border p-5"
                        >
                          <h3 className="font-semibold">
                            {localize('com_ui_rc_setup_no_enabled_projects_title')}
                          </h3>
                          <p className="text-text-secondary text-sm leading-6">
                            {localize('com_ui_rc_setup_no_enabled_projects_body')}
                          </p>
                          <div className="flex flex-wrap gap-3">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={!online || projects.isFetching}
                              onClick={() => void projects.refetch()}
                            >
                              {localize(
                                projects.isFetching
                                  ? 'com_ui_leaf_refreshing'
                                  : 'com_ui_rc_setup_retry',
                              )}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => void logout('/login')}
                            >
                              {localize('com_nav_log_out')}
                            </Button>
                          </div>
                        </div>
                      )}

                      {!online && (
                        <p role="status" className="mt-5 text-sm">
                          {localize('com_ui_rc_setup_offline')}
                        </p>
                      )}
                      {selectionFailed && (
                        <p role="alert" className="mt-5 text-sm">
                          {localize('com_ui_rc_setup_save_failed')}
                        </p>
                      )}

                      <div className="mt-8 flex justify-end">
                        <Button
                          type="submit"
                          disabled={!selectedProject || selectRoom.isLoading || !online}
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
                      <div className="border-border-light bg-surface-primary mt-6 max-h-[52dvh] overflow-y-auto rounded-xl border p-5">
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
                      <div className="border-border-light bg-surface-primary mt-6 max-h-[52dvh] overflow-y-auto rounded-xl border p-5">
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
                      {completionFailed && (
                        <p role="alert" className="mt-5 text-sm">
                          {localize('com_ui_rc_setup_completion_failed')}
                        </p>
                      )}
                      <div className="mt-8 flex flex-wrap justify-between gap-3">
                        <Button type="button" variant="outline" onClick={() => setStep('whatsapp')}>
                          {localize('com_ui_rc_setup_review_setup')}
                        </Button>
                        <Button
                          type="button"
                          disabled={completeSetup.isLoading}
                          onClick={() => void enterRiverChat()}
                        >
                          {localize(
                            completeSetup.isLoading
                              ? 'com_ui_rc_setup_saving'
                              : 'com_ui_rc_setup_enter',
                          )}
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
