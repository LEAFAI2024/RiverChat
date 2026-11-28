import { useEffect, useMemo, useState } from 'react';
import { Button } from '@librechat/client';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, File, Folder, LoaderCircle, RefreshCw } from 'lucide-react';
import { dataService, filexMarkdownLink, filexOpenUrl, QueryKeys } from 'librechat-data-provider';
import type { FilexFileEntry, FilexFilesPage, FilexSearchPage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import useDebounce from '../../../../hooks/Input/useDebounce';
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

function validateDirectoryPage(
  page: FilexFilesPage,
  groupId: string,
  resourceId: string,
  path: string,
): FilexFilesPage {
  if (
    page.resource.id !== resourceId ||
    page.resource.projectId !== groupId ||
    page.path !== path
  ) {
    throw new Error('FILEX_RESOURCE_CHANGED');
  }
  return page;
}

function validateSearchPage(
  page: FilexSearchPage,
  groupId: string,
  resourceId: string,
  path: string,
): FilexSearchPage {
  validateDirectoryPage(page, groupId, resourceId, path);
  return page;
}

function visibleEntries(entries: FilexFileEntry[] | undefined): FilexFileEntry[] {
  return (entries ?? [])
    .filter((entry) => !entry.unsupported)
    .filter(
      (entry) =>
        entry.name.length > 0 &&
        entry.name.length <= 255 &&
        !entry.name.includes('/') &&
        !entry.name.includes('\\') &&
        !/[\u0000-\u001f\u007f]/.test(entry.name),
    )
    .filter(
      (entry) => isSafeRelativePath(entry.path) && entry.path.split('/').at(-1) === entry.name,
    )
    .sort((left, right) => {
      if (left.directory !== right.directory) return left.directory ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
}

function resultFolder(entryPath: string, selectedPath: string): string | undefined {
  const parent = entryPath.split('/').slice(0, -1).join('/');
  if (!parent || parent === selectedPath) return undefined;
  if (selectedPath && parent.startsWith(`${selectedPath}/`)) {
    return parent.slice(selectedPath.length + 1);
  }
  return parent;
}

function FilexFolderBranch({
  groupId,
  userId,
  resourceId,
  entry,
  selectedPath,
  onSelect,
  depth,
}: {
  groupId: string;
  userId: string;
  resourceId: string;
  entry: FilexFileEntry;
  selectedPath: string;
  onSelect: (path: string) => void;
  depth: number;
}) {
  const localize = useLocalize();
  const [expanded, setExpanded] = useState(() => selectedPath.startsWith(`${entry.path}/`));
  const children = useQuery(
    [QueryKeys.filexFiles, 'chat-attach-tree', userId, groupId, resourceId, entry.path],
    async (): Promise<FilexFilesPage> => {
      const page = await dataService.listFilexFiles(groupId, entry.path, resourceId);
      return validateDirectoryPage(page, groupId, resourceId, entry.path);
    },
    {
      enabled: expanded,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const childFolders = useMemo(
    () => visibleEntries(children.data?.entries).filter((child) => child.directory),
    [children.data?.entries],
  );

  useEffect(() => {
    if (selectedPath.startsWith(`${entry.path}/`)) setExpanded(true);
  }, [entry.path, selectedPath]);

  return (
    <li>
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          aria-label={`${localize(
            expanded ? 'com_ui_filex_picker_collapse' : 'com_ui_filex_picker_expand',
          )} ${entry.name}`}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? (
            <ChevronDown className="size-4" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4" aria-hidden="true" />
          )}
        </Button>
        <Button
          type="button"
          variant={selectedPath === entry.path ? 'secondary' : 'ghost'}
          className="min-w-0 flex-1 justify-start gap-2"
          style={{ paddingInlineStart: `${8 + depth * 12}px` }}
          aria-current={selectedPath === entry.path ? 'location' : undefined}
          onClick={() => onSelect(entry.path)}
        >
          <Folder className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{entry.name}</span>
        </Button>
      </div>
      {children.isLoading && expanded && (
        <p role="status" className="text-text-secondary flex items-center gap-1 px-10 py-1 text-xs">
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          {localize('com_ui_filex_picker_loading')}
        </p>
      )}
      {children.isError && expanded && (
        <div role="alert" className="flex items-center justify-between gap-2 px-10 py-1 text-xs">
          <span className="text-status-error-strong">{localize('com_ui_filex_unavailable')}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void children.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {expanded && childFolders.length > 0 && (
        <ul>
          {childFolders.map((child) => (
            <FilexFolderBranch
              key={child.path}
              groupId={groupId}
              userId={userId}
              resourceId={resourceId}
              entry={child}
              selectedPath={selectedPath}
              onSelect={onSelect}
              depth={depth + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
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
  const root = useQuery(
    [QueryKeys.filexFiles, 'chat-attach-tree', userId, groupId, activeSession?.resourceId, ''],
    async (): Promise<FilexFilesPage> => {
      if (!activeSession) throw new Error('FILEX_SESSION_REQUIRED');
      const page = await dataService.listFilexFiles(groupId, '', activeSession.resourceId);
      return validateDirectoryPage(page, groupId, activeSession.resourceId, '');
    },
    {
      enabled: enabled && !!activeSession,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const directory = useQuery(
    [QueryKeys.filexFiles, 'chat-attach-tree', userId, groupId, activeSession?.resourceId, path],
    async (): Promise<FilexFilesPage> => {
      if (!activeSession) throw new Error('FILEX_SESSION_REQUIRED');
      const page = await dataService.listFilexFiles(groupId, path, activeSession.resourceId);
      return validateDirectoryPage(page, groupId, activeSession.resourceId, path);
    },
    {
      enabled: enabled && !!activeSession && isSafeRelativePath(path) && path !== '',
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const searchText = query.trim();
  const searchTooLong = searchText.length > 256;
  const debouncedSearchText = useDebounce(searchText, 300);
  const searchReady = !!searchText && searchText === debouncedSearchText;
  const search = useQuery(
    [
      QueryKeys.filexFiles,
      'chat-attach-search',
      userId,
      groupId,
      activeSession?.resourceId,
      path,
      debouncedSearchText,
    ],
    async (): Promise<FilexSearchPage> => {
      if (!activeSession) throw new Error('FILEX_SESSION_REQUIRED');
      const page = await dataService.searchFilexFiles(
        groupId,
        debouncedSearchText,
        path,
        activeSession.resourceId,
      );
      return validateSearchPage(page, groupId, activeSession.resourceId, path);
    },
    {
      enabled: enabled && !!activeSession && searchReady && !searchTooLong,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );

  const rootFolders = useMemo(
    () => visibleEntries(root.data?.entries).filter((entry) => entry.directory),
    [root.data?.entries],
  );
  const entries = useMemo(
    () =>
      visibleEntries(
        searchText
          ? searchReady
            ? search.data?.entries
            : []
          : path
            ? directory.data?.entries
            : root.data?.entries,
      ),
    [directory.data?.entries, path, root.data?.entries, search.data?.entries, searchReady],
  );
  const folders = useMemo(() => entries.filter((entry) => entry.directory), [entries]);
  const fileEntries = useMemo(() => entries.filter((entry) => !entry.directory), [entries]);
  const isLoading =
    session.isLoading ||
    (searchText
      ? !searchTooLong && (!searchReady || search.isLoading)
      : path
        ? directory.isLoading
        : root.isLoading);
  const isError =
    session.isError || (searchReady ? search.isError : !searchText && !!path && directory.isError);
  const retry = () => {
    if (session.isError || !activeSession) void session.refetch();
    else if (searchReady) void search.refetch();
    else if (path) void directory.refetch();
    else void root.refetch();
  };
  const chooseFolder = (nextPath: string) => setPath(nextPath);
  const currentFolder = path.split('/').at(-1) || activeSession?.displayName || '';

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
        <Button type="button" variant="outline" size="sm" onClick={retry}>
          <RefreshCw className="mr-2 size-4" aria-hidden="true" />
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }

  const currentFolders = visibleEntries(path ? directory.data?.entries : root.data?.entries).filter(
    (entry) => entry.directory,
  );
  const currentFiles = visibleEntries(path ? directory.data?.entries : root.data?.entries).filter(
    (entry) => !entry.directory,
  );

  const renderEntry = (entry: FilexFileEntry): ReactNode => {
    const location = searchText ? resultFolder(entry.path, path) : undefined;
    return (
      <li key={`${entry.directory ? 'folder' : 'file'}:${entry.path}`}>
        <button
          type="button"
          className="text-text-primary hover:bg-surface-hover flex w-full items-center gap-3 px-3 py-2 text-left"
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
            <Folder className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
          ) : (
            <File className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          {location && (
            <span className="text-text-secondary max-w-40 truncate text-xs">{location}</span>
          )}
          {entry.directory && (
            <ChevronRight className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
          )}
        </button>
      </li>
    );
  };

  return (
    <div className="space-y-3 px-3 pb-3">
      <nav aria-label={localize('com_ui_filex_picker_breadcrumb')} className="min-w-0">
        <ol className="text-text-secondary flex min-w-0 items-center gap-1 overflow-x-auto text-sm">
          <li className="shrink-0">
            <button
              type="button"
              className="hover:text-text-primary focus-visible:ring-text-primary rounded-sm focus-visible:outline-none focus-visible:ring-2"
              aria-current={path === '' ? 'page' : undefined}
              onClick={() => setPath('')}
            >
              {activeSession.displayName}
            </button>
          </li>
          {path
            .split('/')
            .filter(Boolean)
            .map((segment, index, parts) => {
              const segmentPath = parts.slice(0, index + 1).join('/');
              const current = index === parts.length - 1;
              return (
                <li key={segmentPath} className="flex min-w-0 shrink-0 items-center gap-1">
                  <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                  {current ? (
                    <span className="text-text-primary max-w-48 truncate" aria-current="page">
                      {segment}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="hover:text-text-primary focus-visible:ring-text-primary max-w-48 truncate rounded-sm focus-visible:outline-none focus-visible:ring-2"
                      onClick={() => setPath(segmentPath)}
                    >
                      {segment}
                    </button>
                  )}
                </li>
              );
            })}
        </ol>
      </nav>
      {!!searchText && (
        <p className="text-text-secondary text-xs" role="status">
          {localize('com_ui_filex_picker_search_scope', { folder: currentFolder })}
        </p>
      )}
      {isLoading && (
        <p className="text-text-secondary flex items-center gap-2 px-1 py-3 text-sm" role="status">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {localize('com_ui_filex_picker_loading')}
        </p>
      )}
      {isError && (
        <div className="flex items-center justify-between gap-3 px-1 py-3" role="alert">
          <span className="text-text-secondary text-sm">
            {localize(
              searchReady ? 'com_ui_filex_picker_search_failed' : 'com_ui_filex_unavailable',
            )}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            <RefreshCw className="mr-2 size-4" aria-hidden="true" />
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {searchText && searchTooLong && (
        <p role="alert" className="text-status-error-strong px-1 py-2 text-sm">
          {localize('com_ui_filex_picker_search_too_long')}
        </p>
      )}
      {!isLoading &&
        !isError &&
        !searchText &&
        !root.isError &&
        currentFolders.length === 0 &&
        currentFiles.length === 0 && (
          <p className="text-text-secondary px-1 py-3 text-sm">
            {localize('com_ui_filex_picker_empty')}
          </p>
        )}
      {!isLoading && !isError && searchReady && !searchTooLong && entries.length === 0 && (
        <p className="text-text-secondary px-1 py-3 text-sm">
          {localize('com_ui_leaf_search_no_results')}
        </p>
      )}
      {searchReady && search.data?.truncated && (
        <p className="text-text-secondary px-1 text-xs" role="status">
          {localize('com_ui_filex_picker_search_truncated')}
        </p>
      )}
      <div className="grid min-h-64 grid-cols-1 gap-3 md:grid-cols-[minmax(12rem,0.9fr)_minmax(0,1.6fr)]">
        <section
          className="min-w-0 rounded-md border p-2"
          aria-label={localize('com_ui_filex_picker_folders')}
        >
          <h3 className="text-text-secondary px-2 pb-1 text-xs font-medium uppercase">
            {localize('com_ui_filex_picker_folders')}
          </h3>
          {root.isLoading ? (
            <p className="text-text-secondary px-2 py-2 text-xs" role="status">
              {localize('com_ui_filex_picker_loading')}
            </p>
          ) : root.isError ? (
            <div role="alert" className="px-2 py-2 text-xs">
              <p className="text-status-error-strong mb-2">
                {localize('com_ui_filex_unavailable')}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void root.refetch()}>
                <RefreshCw className="mr-2 size-3" aria-hidden="true" />
                {localize('com_ui_retry')}
              </Button>
            </div>
          ) : rootFolders.length === 0 ? (
            <p className="text-text-secondary px-2 py-2 text-xs">
              {localize('com_ui_filex_picker_no_folders')}
            </p>
          ) : (
            <ul className="max-h-72 space-y-1 overflow-y-auto">
              {rootFolders.map((folder) => (
                <FilexFolderBranch
                  key={folder.path}
                  groupId={groupId}
                  userId={userId}
                  resourceId={activeSession.resourceId}
                  entry={folder}
                  selectedPath={path}
                  onSelect={chooseFolder}
                  depth={0}
                />
              ))}
            </ul>
          )}
        </section>
        <section
          className="min-w-0"
          aria-label={localize(searchText ? 'com_ui_filex_picker_search_results' : 'com_ui_files')}
        >
          <h3 className="text-text-secondary px-2 pb-1 text-xs font-medium uppercase">
            {localize(searchText ? 'com_ui_filex_picker_search_results' : 'com_ui_files')}
          </h3>
          {!searchText && !isLoading && currentFiles.length === 0 && currentFolders.length > 0 && (
            <p className="text-text-secondary px-2 py-2 text-sm">
              {localize('com_ui_filex_picker_folder_empty')}
            </p>
          )}
          <ul className="max-h-72 divide-y overflow-y-auto">
            {(searchText ? (searchReady ? folders.concat(fileEntries) : []) : currentFiles).map(
              renderEntry,
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
