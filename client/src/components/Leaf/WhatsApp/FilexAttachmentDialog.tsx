import { useEffect, useRef, useState } from 'react';
import { dataService } from 'librechat-data-provider';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder,
  LoaderCircle,
  Search,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@librechat/client';
import type { FilexFileEntry, FilexNativeSession } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import useLocalize, { type TranslationKeys } from '~/hooks/useLocalize';

const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

function isSafeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith('/') &&
    !path.startsWith('\\') &&
    !path.includes('\\') &&
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
  );
}

export default function FilexAttachmentDialog({
  userId,
  select,
  close,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
  titleKey = 'com_ui_whatsapp_filex_title',
  descriptionKey = 'com_ui_whatsapp_filex_description',
  searchKey = 'com_ui_whatsapp_filex_search',
}: {
  userId: string;
  select: (file: File) => void;
  close: () => void;
  maxBytes?: number;
  titleKey?: TranslationKeys;
  descriptionKey?: TranslationKeys;
  searchKey?: TranslationKeys;
}) {
  const localize = useLocalize();
  const context = useLeafContext(userId);
  const [projectId, setProjectId] = useState('');
  const [session, setSession] = useState<FilexNativeSession>();
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<FilexFileEntry[]>([]);
  const [folders, setFolders] = useState<Record<string, FilexFileEntry[]>>({});
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<FilexFileEntry[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string>();
  const requestGeneration = useRef(0);
  const searchGeneration = useRef(0);
  const controller = useRef<AbortController>();
  const projects =
    context.data?.groups.filter(
      (group) => group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED'),
    ) ?? [];

  useEffect(
    () => () => {
      controller.current?.abort();
      requestGeneration.current += 1;
      searchGeneration.current += 1;
    },
    [],
  );

  const openProject = async (id: string) => {
    setProjectId(id);
    setSession(undefined);
    setPath('');
    setEntries([]);
    setFolders({});
    setExpandedFolders(new Set());
    setSearch('');
    setSearchResults([]);
    setSearchTruncated(false);
    setSearching(false);
    setLoading(true);
    setError(undefined);
    const generation = ++requestGeneration.current;
    try {
      const result = await dataService.getFilexNativeSession(id);
      if (generation !== requestGeneration.current) return;
      if (result.status !== 'ready' || result.groupId !== id || !result.resourceId) {
        throw new Error('FILEX_SESSION_SCOPE_INVALID');
      }
      setSession(result);
      const page = await dataService.listFilexFiles(id, '', result.resourceId);
      if (generation !== requestGeneration.current) return;
      if (page.resource.id !== result.resourceId || page.resource.projectId !== id) {
        throw new Error('FILEX_LIST_SCOPE_INVALID');
      }
      setEntries(page.entries);
      setFolders({ '': page.entries });
    } catch {
      if (generation === requestGeneration.current) {
        setError(localize('com_ui_whatsapp_filex_unavailable'));
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  };

  const openDirectory = async (nextPath: string) => {
    if (!session || (nextPath !== '' && !isSafeRelativePath(nextPath))) return;
    setPath(nextPath);
    setEntries([]);
    setSearch('');
    setSearchResults([]);
    setSearchTruncated(false);
    setSearching(false);
    searchGeneration.current += 1;
    setLoading(true);
    setError(undefined);
    const generation = ++requestGeneration.current;
    try {
      const page = await dataService.listFilexFiles(projectId, nextPath, session.resourceId);
      if (generation !== requestGeneration.current) return;
      if (
        page.resource.id !== session.resourceId ||
        page.resource.projectId !== projectId ||
        page.path !== nextPath
      ) {
        throw new Error('FILEX_LIST_SCOPE_INVALID');
      }
      setEntries(page.entries);
      setFolders((current) => ({ ...current, [nextPath]: page.entries }));
    } catch {
      if (generation === requestGeneration.current) {
        setError(localize('com_ui_whatsapp_filex_unavailable'));
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  };

  const loadFolder = async (folder: FilexFileEntry) => {
    if (!session || !folder.directory || !isSafeRelativePath(folder.path)) return;
    if (folders[folder.path]) {
      setExpandedFolders((current) => new Set(current).add(folder.path));
      return;
    }
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError(undefined);
    try {
      const page = await dataService.listFilexFiles(projectId, folder.path, session.resourceId);
      if (generation !== requestGeneration.current) return;
      if (
        page.resource.id !== session.resourceId ||
        page.resource.projectId !== projectId ||
        page.path !== folder.path
      ) {
        throw new Error('FILEX_LIST_SCOPE_INVALID');
      }
      setFolders((current) => ({ ...current, [folder.path]: page.entries }));
      setExpandedFolders((current) => new Set(current).add(folder.path));
    } catch {
      if (generation === requestGeneration.current) {
        setError(localize('com_ui_whatsapp_filex_unavailable'));
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  };

  useEffect(() => {
    const query = search.trim();
    if (!session || !query) {
      searchGeneration.current += 1;
      return;
    }
    const generation = ++searchGeneration.current;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void dataService
        .searchFilexFiles(projectId, query, path, session.resourceId)
        .then((page) => {
          if (generation !== searchGeneration.current) return;
          if (
            page.resource.id !== session.resourceId ||
            page.resource.projectId !== projectId ||
            page.path !== path
          ) {
            throw new Error('FILEX_SEARCH_SCOPE_INVALID');
          }
          setSearchResults(page.entries);
          setSearchTruncated(page.truncated);
        })
        .catch(() => {
          if (generation === searchGeneration.current) {
            setSearchResults([]);
            setSearchTruncated(false);
            setError(localize('com_ui_whatsapp_filex_search_failed'));
          }
        })
        .finally(() => {
          if (generation === searchGeneration.current) setSearching(false);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [localize, path, projectId, search, session]);

  const selectFile = async (entry: FilexFileEntry) => {
    if (
      !session ||
      entry.directory ||
      entry.unsupported ||
      !isSafeRelativePath(entry.path) ||
      entry.path.split('/').at(-1) !== entry.name ||
      (entry.size !== null && entry.size > maxBytes)
    ) {
      setError(localize('com_ui_whatsapp_filex_file_unavailable'));
      return;
    }
    controller.current?.abort();
    const activeController = new AbortController();
    controller.current = activeController;
    setDownloading(true);
    setError(undefined);
    try {
      const response = await dataService.getFilexFileContent(
        projectId,
        entry.path,
        session.resourceId,
        activeController.signal,
      );
      if (activeController.signal.aborted) return;
      if (!(response.data instanceof Blob) || response.data.size > maxBytes) {
        throw new Error('FILEX_FILE_SIZE_INVALID');
      }
      const contentType = entry.contentType || response.data.type || 'application/octet-stream';
      select(new File([response.data], entry.name, { type: contentType }));
    } catch {
      if (!activeController.signal.aborted) {
        setError(localize('com_ui_whatsapp_filex_download_failed'));
      }
    } finally {
      if (controller.current === activeController) controller.current = undefined;
      if (!activeController.signal.aborted) setDownloading(false);
    }
  };

  const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

  const renderFolder = (folder: FilexFileEntry, depth: number): ReactNode => {
    const expanded = expandedFolders.has(folder.path);
    const children = folders[folder.path] ?? [];
    return (
      <div key={folder.path}>
        <div className="flex min-w-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            aria-label={
              localize(
                expanded
                  ? 'com_ui_whatsapp_filex_collapse_folder'
                  : 'com_ui_whatsapp_filex_expand_folder',
              ) + ` ${folder.name}`
            }
            aria-expanded={expanded}
            disabled={loading || downloading}
            onClick={() => {
              if (expanded) {
                setExpandedFolders((current) => {
                  const next = new Set(current);
                  next.delete(folder.path);
                  return next;
                });
              } else {
                void loadFolder(folder);
              }
            }}
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" className="size-4" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-4" />
            )}
          </Button>
          <Button
            type="button"
            variant={path === folder.path ? 'secondary' : 'ghost'}
            className="min-w-0 flex-1 justify-start gap-2"
            style={{ paddingInlineStart: `${8 + depth * 12}px` }}
            disabled={loading || downloading}
            onClick={() => void openDirectory(folder.path)}
          >
            <Folder aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">{folder.name}</span>
          </Button>
        </div>
        {expanded &&
          children
            .filter((entry) => entry.directory)
            .map((child) => renderFolder(child, depth + 1))}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !downloading && close()}>
      <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{localize(titleKey)}</DialogTitle>
          <DialogDescription>{localize(descriptionKey)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4">
          {context.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
          {context.locked && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_filex_unavailable')}
            </p>
          )}
          {context.isError && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_filex_unavailable')}
            </p>
          )}
          {!projectId && !context.isLoading && !context.isError && !context.locked && (
            <div className="space-y-2">
              {projects.map((project) => (
                <Button
                  key={project.groupId}
                  type="button"
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() => void openProject(project.groupId)}
                >
                  <Folder aria-hidden="true" className="size-4" />
                  <span className="truncate">{project.name}</span>
                </Button>
              ))}
              {projects.length === 0 && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_whatsapp_filex_no_projects')}
                </p>
              )}
            </div>
          )}
          {projectId && (
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={localize('com_ui_back')}
                disabled={loading || downloading}
                onClick={() => {
                  if (!path) {
                    setProjectId('');
                    setSession(undefined);
                    setEntries([]);
                    setError(undefined);
                    requestGeneration.current += 1;
                  } else {
                    void openDirectory(parentPath);
                  }
                }}
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
              </Button>
              <p className="text-text-secondary min-w-0 flex-1 truncate text-sm">
                {session?.displayName}
                {path ? ` / ${path}` : ''}
              </p>
            </div>
          )}
          {session && (
            <label className="relative block">
              <Search
                aria-hidden="true"
                className="text-text-secondary absolute left-3 top-1/2 size-4 -translate-y-1/2"
              />
              <Input
                type="search"
                value={search}
                maxLength={256}
                aria-label={localize(searchKey)}
                placeholder={localize(searchKey)}
                disabled={loading || downloading}
                className="pl-9"
                onChange={(event) => {
                  const value = event.target.value;
                  searchGeneration.current += 1;
                  setSearch(value);
                  setSearchResults([]);
                  setSearchTruncated(false);
                  setSearching(Boolean(value.trim()));
                  setError(undefined);
                }}
              />
            </label>
          )}
          {loading && (
            <p role="status" className="text-text-secondary flex items-center gap-2 text-sm">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              {localize('com_ui_loading')}
            </p>
          )}
          {downloading && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_filex_downloading')}
            </p>
          )}
          {error && (
            <p role="alert" className="text-status-error-strong text-sm">
              {error}
            </p>
          )}
          {session && (
            <div className="grid min-h-64 grid-cols-1 gap-4 md:grid-cols-[minmax(13rem,0.9fr)_minmax(0,1.6fr)]">
              <section
                className="min-w-0 rounded-md border p-2"
                aria-label={localize('com_ui_whatsapp_filex_folders')}
              >
                <p className="text-text-secondary px-2 pb-1 text-xs font-medium uppercase tracking-wide">
                  {localize('com_ui_whatsapp_filex_folders')}
                </p>
                <div className="max-h-72 space-y-1 overflow-y-auto">
                  <Button
                    type="button"
                    variant={path === '' ? 'secondary' : 'ghost'}
                    className="w-full justify-start gap-2"
                    disabled={loading || downloading}
                    onClick={() => void openDirectory('')}
                  >
                    <Folder aria-hidden="true" className="size-4 shrink-0" />
                    <span className="truncate">{session.displayName}</span>
                  </Button>
                  {(folders[''] ?? entries)
                    .filter((entry) => entry.directory)
                    .map((folder) => renderFolder(folder, 0))}
                </div>
              </section>
              <section
                className="min-w-0"
                aria-label={localize(
                  search.trim()
                    ? 'com_ui_whatsapp_filex_search_results'
                    : 'com_ui_whatsapp_filex_files',
                )}
              >
                <p className="text-text-secondary pb-1 text-xs font-medium uppercase tracking-wide">
                  {localize(
                    search.trim()
                      ? 'com_ui_whatsapp_filex_search_results'
                      : 'com_ui_whatsapp_filex_files',
                  )}
                </p>
                {searching && (
                  <p role="status" className="text-text-secondary text-sm">
                    {localize('com_ui_loading')}
                  </p>
                )}
                {!searching && search.trim() && searchResults.length === 0 && !error && (
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_whatsapp_filex_search_empty')}
                  </p>
                )}
                {!loading &&
                  !searching &&
                  !search.trim() &&
                  entries.filter((entry) => !entry.directory).length === 0 &&
                  !error && (
                    <p className="text-text-secondary text-sm">
                      {localize('com_ui_whatsapp_filex_no_files')}
                    </p>
                  )}
                {searchTruncated && (
                  <p className="text-text-secondary pb-2 text-xs">
                    {localize('com_ui_whatsapp_filex_search_truncated')}
                  </p>
                )}
                <div className="max-h-72 space-y-1 overflow-y-auto">
                  {(search.trim()
                    ? searchResults
                    : entries.filter((entry) => !entry.directory)
                  ).map((entry) => {
                    const tooLarge = entry.size !== null && entry.size > maxBytes;
                    const validPath = isSafeRelativePath(entry.path);
                    const resultPath = entry.path.includes('/')
                      ? entry.path.slice(0, entry.path.lastIndexOf('/'))
                      : '';
                    return (
                      <Button
                        key={`${entry.directory ? 'directory' : 'file'}:${entry.path}`}
                        type="button"
                        variant="row-action"
                        className="w-full justify-start"
                        disabled={
                          loading ||
                          downloading ||
                          !validPath ||
                          (!entry.directory && (entry.unsupported || tooLarge))
                        }
                        onClick={() =>
                          entry.directory ? void openDirectory(entry.path) : void selectFile(entry)
                        }
                      >
                        {entry.directory ? (
                          <Folder aria-hidden="true" className="size-4 shrink-0" />
                        ) : (
                          <FileIcon aria-hidden="true" className="size-4 shrink-0" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-left">{entry.name}</span>
                        {search.trim() && resultPath && (
                          <span className="text-text-secondary max-w-40 truncate text-xs">
                            {resultPath}
                          </span>
                        )}
                        {tooLarge && (
                          <span className="text-text-secondary text-xs">
                            {localize('com_ui_whatsapp_filex_too_large')}
                          </span>
                        )}
                      </Button>
                    );
                  })}
                </div>
              </section>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={downloading} onClick={close}>
              {localize('com_ui_cancel')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
