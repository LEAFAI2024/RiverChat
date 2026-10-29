import { useState } from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { Button, Input, Label, useToastContext } from '@librechat/client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  NextcloudFileResourceInput,
  NextcloudFileResourceSummary,
} from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useLocalize } from '~/hooks';

type Draft = NextcloudFileResourceInput & { active: boolean };

class EmptyProjectPageError extends Error {}

const emptyDraft = (): Draft => ({
  projectId: '',
  serverUrl: '',
  displayName: '',
  username: '',
  appPassword: '',
  rootPath: '/',
  active: true,
  reason: '',
});

export default function NextcloudFileResources() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<NextcloudFileResourceSummary | null>(null);
  const [nextPageFailure, setNextPageFailure] = useState<{ offset: number; error: unknown } | null>(
    null,
  );
  const [fetchingNextPage, setFetchingNextPage] = useState(false);
  const resources = useQuery([QueryKeys.adminNextcloudFiles], dataService.listAdminNextcloudFiles, {
    retry: false,
  });
  const projects = useInfiniteQuery(
    [QueryKeys.adminNextcloudFilesProjects],
    async ({ pageParam = 0 }) => {
      const page = await dataService.listAdminNextcloudFileProjects(100, pageParam);
      if (page.projects.length === 0 && page.offset < page.total) {
        throw new EmptyProjectPageError();
      }
      return page;
    },
    {
      retry: false,
      getNextPageParam: (page) => {
        const nextOffset = page.offset + page.projects.length;
        return nextOffset < page.total ? nextOffset : undefined;
      },
    },
  );
  const seenProjects = new Set<string>();
  const projectList = (projects.data?.pages.flatMap((page) => page.projects) ?? []).filter(
    (project) => {
      if (seenProjects.has(project.groupId)) return false;
      seenProjects.add(project.groupId);
      return true;
    },
  );
  const save = useMutation(
    (input: Draft) =>
      editing
        ? dataService.updateAdminNextcloudFileResource(editing.id, {
            projectId: input.projectId,
            serverUrl: input.serverUrl,
            displayName: input.displayName,
            username: input.username,
            rootPath: input.rootPath,
            ...(input.appPassword ? { appPassword: input.appPassword } : {}),
            active: input.active,
            reason: input.reason,
            expectedRevision: editing.revision,
          })
        : dataService.createAdminNextcloudFileResource(input),
    {
      retry: false,
      onSuccess: async () => {
        await queryClient.invalidateQueries([QueryKeys.adminNextcloudFiles]);
        setDraft(null);
        setEditing(null);
        showToast({
          status: 'success',
          message: localize('com_ui_nextcloud_files_resource_saved'),
        });
      },
      onError: async (error) => {
        const response = (
          error as {
            response?: { data?: { committed?: boolean; error_code?: string } };
          }
        )?.response?.data;
        const committed = response?.committed === true;
        const definitive = [
          'NEXTCLOUD_FILES_PROJECT_INVALID',
          'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED',
          'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT',
          'NEXTCLOUD_FILES_SERVER_PASSWORD_REQUIRED',
          'NEXTCLOUD_FILES_RESOURCE_INPUT_INVALID',
          'NEXTCLOUD_FILES_RESOURCE_ID_INVALID',
          'NEXTCLOUD_FILES_RESOURCE_NOT_FOUND',
          'TENANT_CONTEXT_REQUIRED',
          'AUTHENTICATED_ACTOR_REQUIRED',
          'NEXTCLOUD_FILES_RESOURCE_CREATE_FAILED',
          'NEXTCLOUD_FILES_RESOURCE_UPDATE_FAILED',
        ];
        const uncertain = !response?.error_code || !definitive.includes(response.error_code);
        if (
          committed ||
          uncertain ||
          response?.error_code === 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT'
        ) {
          await queryClient.invalidateQueries([QueryKeys.adminNextcloudFiles]);
        }
        if (committed || uncertain) {
          setDraft(null);
          setEditing(null);
        }
        let message:
          | 'com_ui_nextcloud_files_resource_save_failed'
          | 'com_ui_nextcloud_files_resource_saved_audit_warning'
          | 'com_ui_nextcloud_files_save_uncertain'
          | 'com_ui_nextcloud_files_project_not_observed'
          | 'com_ui_nextcloud_files_project_already_assigned'
          | 'com_ui_nextcloud_files_resource_revision_conflict'
          | 'com_ui_nextcloud_files_server_password_required' =
          'com_ui_nextcloud_files_resource_save_failed';
        if (committed) message = 'com_ui_nextcloud_files_resource_saved_audit_warning';
        else if (uncertain) message = 'com_ui_nextcloud_files_save_uncertain';
        else if (response?.error_code === 'NEXTCLOUD_FILES_PROJECT_INVALID')
          message = 'com_ui_nextcloud_files_project_not_observed';
        else if (response?.error_code === 'NEXTCLOUD_FILES_PROJECT_ALREADY_ASSIGNED')
          message = 'com_ui_nextcloud_files_project_already_assigned';
        else if (response?.error_code === 'NEXTCLOUD_FILES_RESOURCE_REVISION_CONFLICT')
          message = 'com_ui_nextcloud_files_resource_revision_conflict';
        else if (response?.error_code === 'NEXTCLOUD_FILES_SERVER_PASSWORD_REQUIRED')
          message = 'com_ui_nextcloud_files_server_password_required';
        showToast({
          status: 'error',
          message: localize(message),
        });
      },
    },
  );

  const beginEdit = (resource: NextcloudFileResourceSummary) => {
    setEditing(resource);
    setDraft({
      projectId: resource.projectId,
      serverUrl: resource.serverUrl,
      displayName: resource.displayName,
      username: resource.username,
      appPassword: '',
      rootPath: resource.rootPath,
      active: resource.active,
      reason: '',
    });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (draft) save.mutate(draft);
  };
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const fetchNextPage = async () => {
    const lastPage = projects.data?.pages[projects.data.pages.length - 1];
    if (!lastPage) return;
    const offset = nextPageFailure?.offset ?? lastPage.offset + lastPage.projects.length;
    setFetchingNextPage(true);
    try {
      const result = await projects.fetchNextPage({ pageParam: offset });
      if (result.isError) {
        setNextPageFailure({ offset, error: result.error });
      } else if (result.data?.pageParams[result.data.pageParams.length - 1] === offset) {
        setNextPageFailure(null);
      }
    } finally {
      setFetchingNextPage(false);
    }
  };

  return (
    <section className="border-border-light space-y-4 rounded-xl border p-4">
      <div>
        <h3 className="font-semibold">{localize('com_ui_nextcloud_files_resources')}</h3>
        <p className="text-text-secondary mt-1 text-sm">
          {localize('com_ui_nextcloud_files_resources_description')}
        </p>
        <p className="text-text-secondary mt-1 text-sm">
          {localize('com_ui_nextcloud_files_projects_observed_only')}
        </p>
      </div>
      {resources.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {resources.isError && (
        <div>
          <p role="alert" className="text-text-secondary text-sm">
            {localize('com_ui_nextcloud_files_resources_load_failed')}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void resources.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {!resources.isLoading && !resources.isError && (
        <div className="divide-border-light divide-y rounded-lg border">
          {(resources.data?.resources ?? []).map((resource) => (
            <div
              key={resource.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{resource.displayName}</p>
                <p className="text-text-secondary text-sm">
                  {projectList.find(({ groupId }) => groupId === resource.projectId)?.name ??
                    resource.projectId}{' '}
                  · {resource.username} ·{' '}
                  {resource.active
                    ? localize('com_ui_active')
                    : localize('com_ui_nextcloud_files_resource_inactive')}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => beginEdit(resource)}>
                {localize('com_ui_edit')}
              </Button>
            </div>
          ))}
          {!resources.data?.resources.length && (
            <p className="text-text-secondary p-3 text-sm">
              {localize('com_ui_nextcloud_files_resources_empty')}
            </p>
          )}
        </div>
      )}
      {!draft ? (
        <Button variant="outline" onClick={() => setDraft(emptyDraft())}>
          {localize('com_ui_nextcloud_files_add_resource')}
        </Button>
      ) : (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <div className="space-y-1">
            <Label htmlFor="nextcloud-files-project">
              {localize('com_ui_nextcloud_files_project')}
            </Label>
            <select
              id="nextcloud-files-project"
              required
              value={draft.projectId}
              onChange={(event) => update('projectId', event.target.value)}
              className="border-border-medium bg-surface-primary text-text-primary h-10 w-full rounded-lg border px-3"
            >
              <option value="">{localize('com_ui_nextcloud_files_select_project')}</option>
              {editing && !projectList.some(({ groupId }) => groupId === editing.projectId) && (
                <option value={editing.projectId}>{editing.projectId}</option>
              )}
              {projectList.map((project) => (
                <option key={project.groupId} value={project.groupId}>
                  {project.name}
                </option>
              ))}
            </select>
            {nextPageFailure && (
              <div>
                <p role="alert" className="text-text-secondary text-xs">
                  {localize(
                    nextPageFailure.error instanceof EmptyProjectPageError
                      ? 'com_ui_nextcloud_files_projects_empty_page'
                      : 'com_ui_nextcloud_files_projects_more_failed',
                  )}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={projects.isFetching || fetchingNextPage}
                  onClick={() => void fetchNextPage()}
                >
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {projects.isError &&
              !fetchingNextPage &&
              (!nextPageFailure || projects.error !== nextPageFailure.error) && (
                <div>
                  <p role="alert" className="text-text-secondary text-xs">
                    {localize(
                      projects.error instanceof EmptyProjectPageError
                        ? 'com_ui_nextcloud_files_projects_empty_page'
                        : 'com_ui_nextcloud_files_projects_failed',
                    )}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={projects.isFetching}
                    onClick={() => void projects.refetch()}
                  >
                    {localize('com_ui_retry')}
                  </Button>
                </div>
              )}
            {projects.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
            {projects.isFetchingNextPage && (
              <p role="status">{localize('com_ui_loading_more_data')}</p>
            )}
            {projects.hasNextPage && !projects.isError && !nextPageFailure && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={projects.isFetching || fetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {localize('com_ui_load_more')}
              </Button>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="nextcloud-files-name">
              {localize('com_ui_nextcloud_files_resource_name')}
            </Label>
            <Input
              id="nextcloud-files-name"
              required
              maxLength={120}
              value={draft.displayName}
              onChange={(event) => update('displayName', event.target.value)}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="nextcloud-files-server-url">
              {localize('com_ui_nextcloud_files_server_url')}
            </Label>
            <Input
              id="nextcloud-files-server-url"
              type="url"
              required
              maxLength={2048}
              placeholder="https://cloud.example.com"
              value={draft.serverUrl}
              onChange={(event) => update('serverUrl', event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="nextcloud-files-username">
              {localize('com_ui_nextcloud_files_username')}
            </Label>
            <Input
              id="nextcloud-files-username"
              required
              maxLength={320}
              autoComplete="off"
              value={draft.username}
              onChange={(event) => update('username', event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="nextcloud-files-password">
              {localize(
                editing
                  ? 'com_ui_nextcloud_files_replace_password'
                  : 'com_ui_nextcloud_files_app_password',
              )}
            </Label>
            <Input
              id="nextcloud-files-password"
              type="password"
              required={!editing}
              autoComplete="new-password"
              value={draft.appPassword}
              onChange={(event) => update('appPassword', event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="nextcloud-files-root">
              {localize('com_ui_nextcloud_files_root_path')}
            </Label>
            <Input
              id="nextcloud-files-root"
              required
              maxLength={1024}
              value={draft.rootPath}
              onChange={(event) => update('rootPath', event.target.value)}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="nextcloud-files-reason">
              {localize('com_ui_nextcloud_files_change_reason')}
            </Label>
            <Input
              id="nextcloud-files-reason"
              required
              maxLength={1000}
              value={draft.reason}
              onChange={(event) => update('reason', event.target.value)}
            />
          </div>
          {editing && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.active}
                onChange={(event) => update('active', event.target.checked)}
              />
              {localize('com_ui_nextcloud_files_resource_active')}
            </label>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={save.isLoading || projects.isLoading}>
              {save.isLoading ? localize('com_ui_saving') : localize('com_ui_save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDraft(null);
                setEditing(null);
              }}
            >
              {localize('com_ui_cancel')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
