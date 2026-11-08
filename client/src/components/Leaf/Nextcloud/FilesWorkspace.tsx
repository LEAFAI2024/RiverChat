import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button } from '@librechat/client';
import { useSearchParams } from 'react-router-dom';
import { Files, Folder, RefreshCw, Search } from 'lucide-react';
import {
  DynamicQueryKeys,
  QueryKeys,
  PermissionTypes,
  Permissions,
  dataService,
} from 'librechat-data-provider';
import type { NextcloudFileEntry } from 'librechat-data-provider';
import type { FileSelection } from './Preview';
import type { TranslationKeys } from '~/hooks';
import { useLeafContext, useLeafConversationRoom } from '~/data-provider/Leaf/hooks';
import { useAuthContext, useLocalize } from '~/hooks';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import Preview from './Preview';

function errorMessage(error: unknown): TranslationKeys {
  const code = (error as { response?: { data?: { error_code?: string } } })?.response?.data
    ?.error_code;
  if (code === 'FILEX_IDENTITY_UNASSIGNED') return 'com_ui_filex_identity_unassigned';
  if (code === 'FILEX_RESOURCE_UNASSIGNED') return 'com_ui_filex_unassigned';
  if (code === 'FILEX_UNAVAILABLE' || code === 'FILEX_READ_FAILED')
    return 'com_ui_filex_unavailable';
  if (code === 'NEXTCLOUD_FILES_RESOURCE_UNASSIGNED') return 'com_ui_nextcloud_files_unassigned';
  if (code === 'NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED')
    return 'com_ui_nextcloud_group_access_denied';
  if (code === 'NEXTCLOUD_FILES_URL_INVALID') return 'com_ui_nextcloud_url_invalid';
  if (code === 'NEXTCLOUD_FILES_CREDENTIAL_INVALID')
    return 'com_ui_nextcloud_files_credential_invalid';
  if (code === 'NEXTCLOUD_FILES_PROVIDER_ACCESS_DENIED')
    return 'com_ui_nextcloud_files_provider_access_denied';
  if (code === 'LEAF_SESSION_REQUIRED') return 'com_ui_nextcloud_group_load_failed';
  return 'com_ui_nextcloud_files_load_failed';
}

function parentPath(path: string): string {
  const segments = path.split('/').filter(Boolean);
  segments.pop();
  return segments.join('/');
}

function FileRow({
  entry,
  onOpen,
  onOpenFile,
}: {
  entry: NextcloudFileEntry;
  onOpen: (path: string) => void;
  onOpenFile: (entry: NextcloudFileEntry) => void;
}) {
  const localize = useLocalize();
  return (
    <tr className="border-border-light border-t">
      <td className="px-4 py-3">
        {entry.unsupported && (
          <span className="text-text-secondary flex items-center gap-2">
            <Files className="size-4 shrink-0" aria-hidden="true" />
            <span className="break-all">{entry.name}</span>
            <span className="text-sm">{localize('com_ui_nextcloud_file_unsupported_name')}</span>
          </span>
        )}
        {!entry.unsupported && entry.directory && (
          <button
            type="button"
            className="text-text-primary flex items-center gap-2 text-left hover:underline"
            onClick={() => onOpen(entry.path)}
          >
            <Folder className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
            <span className="break-all">{entry.name}</span>
          </button>
        )}
        {!entry.unsupported && !entry.directory && (
          <button
            type="button"
            className="text-text-primary flex items-center gap-2 text-left hover:underline"
            onClick={() => onOpenFile(entry)}
          >
            <Files className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
            <span className="break-all">{entry.name}</span>
          </button>
        )}
      </td>
      <td className="text-text-secondary hidden px-4 py-3 text-sm sm:table-cell">
        {entry.modified ? new Date(entry.modified).toLocaleString() : '-'}
      </td>
      <td className="text-text-secondary hidden px-4 py-3 text-sm sm:table-cell">
        {entry.directory || entry.size == null ? '-' : `${(entry.size / 1024).toFixed(1)} KB`}
      </td>
    </tr>
  );
}

export default function FilesWorkspace({
  provider = 'nextcloud',
}: {
  provider?: 'nextcloud' | 'filex';
}) {
  const localize = useLocalize();
  const { user, roles, roleLoadFailed, retryRoles } = useAuthContext();
  const [searchParams] = useSearchParams();
  const [path, setPath] = useState('');
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    permission: Permissions.READ,
  });
  const conversationId = searchParams.get('conversationId') ?? undefined;
  const hasBoundConversation = !!conversationId && conversationId !== 'new';
  const leafContext = useLeafContext(user?.id ?? '');
  const boundRoom = useLeafConversationRoom(
    user?.id ?? '',
    conversationId,
    !!leafContext.data && !leafContext.locked,
  );
  const activeRoom =
    conversationId && conversationId !== 'new' ? boundRoom.data : leafContext.data?.room;
  const activeProjectId = activeRoom?.type === 'single' ? activeRoom.groupIds[0] : undefined;
  const project = leafContext.data?.groups.find((entry) => entry.groupId === activeProjectId);
  const projectReady =
    !!project?.snapshot &&
    ['FRESH', 'CACHED'].includes(project.state) &&
    activeRoom?.state === 'READY';

  useEffect(() => {
    setPath('');
    setSearch('');
  }, [activeProjectId, user?.id, provider]);

  const fileQuery = useQuery(
    provider === 'filex'
      ? [QueryKeys.filexFiles, user?.id, activeProjectId, path]
      : DynamicQueryKeys.nextcloudFiles(user?.id ?? '', activeProjectId ?? '', path),
    () => {
      if (!activeProjectId) throw new Error('NEXTCLOUD_FILES_PROJECT_REQUIRED');
      return provider === 'filex'
        ? dataService.listFilexFiles(activeProjectId, path)
        : dataService.listNextcloudFiles(activeProjectId, path);
    },
    {
      enabled:
        !!user?.id && !!activeProjectId && projectReady && !leafContext.locked && canUse && canRead,
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
      refetchOnMount: 'always',
    },
  );

  useEffect(() => {
    setSelection(null);
  }, [
    provider,
    user?.id,
    activeProjectId,
    fileQuery.data?.resource.id,
    fileQuery.isError,
    canUse,
    canRead,
    roleLoadFailed,
    leafContext.locked,
    leafContext.isError,
    boundRoom.isError,
    projectReady,
  ]);

  if (roleLoadFailed) {
    return (
      <div className="p-4">
        <Alert variant="error">{localize('com_ui_leaf_roles_load_failed')}</Alert>
        <Button variant="outline" size="sm" className="mt-2" onClick={retryRoles}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }
  if (user?.role != null && !roles?.[user.role]) {
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  }
  if (!canUse || !canRead)
    return (
      <div className="p-4">
        <Alert variant="warning">{localize('com_ui_leaf_feature_denied')}</Alert>
      </div>
    );
  if (
    user?.provider !== 'leaf' ||
    !user.id ||
    leafContext.isError ||
    leafContext.locked ||
    (hasBoundConversation && boundRoom.isError)
  ) {
    return (
      <div className="p-4">
        <Alert variant="error">{localize('com_ui_nextcloud_group_load_failed')}</Alert>
      </div>
    );
  }
  if (leafContext.isLoading || (hasBoundConversation && boundRoom.isLoading)) {
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  }
  if (!projectReady || !activeProjectId) {
    return (
      <div className="p-4">
        <Alert variant="warning">{localize('com_ui_nextcloud_files_project_required')}</Alert>
      </div>
    );
  }

  const entries =
    fileQuery.data?.entries.filter((entry) =>
      entry.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    ) ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3">
        <div className="text-text-secondary flex min-w-0 items-center gap-2 text-sm">
          <Files className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium">{project?.name ?? activeProjectId}</span>
          <span aria-hidden="true">/</span>
          <span className="truncate">
            {path ||
              fileQuery.data?.resource.displayName ||
              localize('com_ui_nextcloud_files_root')}
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void fileQuery.refetch()}
          disabled={fileQuery.isFetching}
        >
          <RefreshCw
            className={`mr-2 size-4 ${fileQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {localize('com_ui_refresh')}
        </Button>
      </div>
      <div className="border-border-light flex flex-wrap items-center gap-3 border-b px-6 py-3">
        <div className="relative min-w-48 flex-1 sm:max-w-md">
          <Search
            className="text-text-secondary absolute top-1/2 left-3 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            aria-label={localize('com_ui_nextcloud_search_files')}
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary focus:border-border-heavy h-10 w-full rounded-lg border pr-3 pl-9 outline-none"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={localize('com_ui_nextcloud_search_files')}
          />
        </div>
        {path && (
          <Button variant="outline" size="sm" onClick={() => setPath(parentPath(path))}>
            {localize('com_ui_back')}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {fileQuery.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
        {fileQuery.isError && (
          <div>
            <Alert variant="error">{localize(errorMessage(fileQuery.error))}</Alert>
            <Button variant="outline" className="mt-3" onClick={() => void fileQuery.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        )}
        {!fileQuery.isLoading && !fileQuery.isError && (
          <div className="border-border-light overflow-hidden rounded-xl border">
            <table className="w-full border-collapse text-left">
              <thead className="bg-surface-secondary text-text-secondary text-sm font-medium">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {localize('com_ui_nextcloud_file_name')}
                  </th>
                  <th scope="col" className="hidden px-4 py-3 sm:table-cell">
                    {localize('com_ui_nextcloud_file_modified')}
                  </th>
                  <th scope="col" className="hidden px-4 py-3 sm:table-cell">
                    {localize('com_ui_nextcloud_file_size')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <FileRow
                    key={entry.path}
                    entry={entry}
                    onOpen={setPath}
                    onOpenFile={(file) => {
                      if (!fileQuery.data) return;
                      setSelection({
                        userId: user.id,
                        projectId: activeProjectId,
                        resourceId: fileQuery.data.resource.id,
                        path: file.path,
                        name: file.name,
                      });
                    }}
                  />
                ))}
              </tbody>
            </table>
            {entries.length === 0 && (
              <p className="text-text-secondary px-6 py-12 text-center text-sm">
                {search
                  ? localize('com_ui_nextcloud_files_search_empty')
                  : localize('com_ui_nextcloud_files_empty')}
              </p>
            )}
          </div>
        )}
      </div>
      {selection &&
        !fileQuery.isError &&
        selection.userId === user.id &&
        selection.projectId === activeProjectId &&
        selection.resourceId === fileQuery.data?.resource.id && (
          <Preview
            key={`${provider}:${selection.userId}:${selection.projectId}:${selection.resourceId}:${selection.path}`}
            selection={selection}
            provider={provider}
            onClose={() => setSelection(null)}
          />
        )}
    </div>
  );
}
