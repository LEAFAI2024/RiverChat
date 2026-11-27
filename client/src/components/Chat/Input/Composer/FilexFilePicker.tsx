import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, File, Folder, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@librechat/client';
import { dataService, filexMarkdownLink, filexOpenUrl, QueryKeys } from 'librechat-data-provider';
import type { FilexFilesPage } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

function isSafeRelativePath(path: string): boolean {
  return (
    path.length <= 1024 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !path.includes('//') &&
    !/[\u0000-\u001f\u007f]/.test(path) &&
    (path === '' ||
      path.split('/').every((segment) => segment && segment !== '.' && segment !== '..'))
  );
}

function parentPath(path: string): string {
  const separator = path.lastIndexOf('/');
  return separator < 0 ? '' : path.slice(0, separator);
}

export default function FilexFilePicker({
  groupId,
  userId,
  enabled,
  query,
  onSelect,
}: {
  groupId: string;
  userId: string;
  enabled: boolean;
  query: string;
  onSelect: (markdownLink: string) => void;
}) {
  const localize = useLocalize();
  const [path, setPath] = useState('');
  const session = useQuery(
    [QueryKeys.filexNativeSession, userId, groupId],
    () => dataService.getFilexNativeSession(groupId),
    { enabled: enabled && !!userId && !!groupId, retry: false, cacheTime: 0 },
  );
  const activeSession =
    session.data?.status === 'ready' && session.data.groupId === groupId ? session.data : undefined;
  const files = useQuery(
    [QueryKeys.filexFiles, 'chat-attach', userId, groupId, activeSession?.resourceId, path],
    async (): Promise<FilexFilesPage> => {
      if (!activeSession) throw new Error('FILEX_SESSION_REQUIRED');
      const result = await dataService.listFilexFiles(groupId, path, activeSession.resourceId);
      if (
        result.resource.id !== activeSession.resourceId ||
        result.resource.projectId !== groupId
      ) {
        throw new Error('FILEX_RESOURCE_CHANGED');
      }
      return result;
    },
    {
      enabled: enabled && !!activeSession && isSafeRelativePath(path),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (files.data?.entries ?? [])
      .filter((entry) => !entry.unsupported)
      .filter(
        (entry) =>
          entry.name.length > 0 &&
          entry.name.length <= 255 &&
          !entry.name.includes('/') &&
          !entry.name.includes('\\') &&
          !/[\u0000-\u001f\u007f]/.test(entry.name),
      )
      .filter((entry) => !needle || entry.name.toLowerCase().includes(needle))
      .filter(
        (entry) =>
          isSafeRelativePath(entry.path) && entry.path.split('/').at(-1) === entry.name,
      );
  }, [files.data?.entries, query]);

  if (session.isLoading) {
    return (
      <p className="text-text-secondary flex items-center gap-2 px-4 py-5 text-sm" role="status">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {localize('com_ui_filex_picker_loading')}
      </p>
    );
  }

  if (session.isError || !activeSession) {
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-5" role="alert">
        <span className="text-text-secondary text-sm">{localize('com_ui_filex_unavailable')}</span>
        <Button type="button" variant="outline" size="sm" onClick={() => void session.refetch()}>
          <RefreshCw className="mr-2 size-4" aria-hidden="true" />
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  return (
    <div className="divide-y">
      {path !== '' && (
        <button
          type="button"
          className="text-text-secondary hover:bg-surface-hover flex w-full items-center gap-3 px-4 py-3 text-left text-sm"
          onClick={() => setPath(parentPath(path))}
        >
          <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
          {localize('com_ui_filex_picker_parent')}
        </button>
      )}
      {files.isLoading && (
        <p className="text-text-secondary flex items-center gap-2 px-4 py-5 text-sm" role="status">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {localize('com_ui_filex_picker_loading')}
        </p>
      )}
      {files.isError && (
        <div className="flex items-center justify-between gap-3 px-4 py-5" role="alert">
          <span className="text-text-secondary text-sm">
            {localize('com_ui_filex_unavailable')}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void files.refetch()}>
            <RefreshCw className="mr-2 size-4" aria-hidden="true" />
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {!files.isLoading && !files.isError && entries.length === 0 && (
        <p className="text-text-secondary px-4 py-5 text-sm">
          {query.trim()
            ? localize('com_ui_leaf_search_no_results')
            : localize('com_ui_filex_picker_empty')}
        </p>
      )}
      {!files.isLoading &&
        !files.isError &&
        entries.map((entry) => (
          <button
            key={`${entry.directory ? 'folder' : 'file'}:${entry.path}`}
            type="button"
            className="text-text-primary hover:bg-surface-hover flex w-full items-center gap-3 px-4 py-3 text-left"
            onClick={() => {
              if (entry.directory) {
                setPath(entry.path);
                return;
              }
              const link = filexOpenUrl(groupId, activeSession.resourceId, entry.path, entry.name);
              onSelect(filexMarkdownLink(entry.name, link));
            }}
          >
            {entry.directory ? (
              <Folder className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
            ) : (
              <File className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        ))}
    </div>
  );
}
