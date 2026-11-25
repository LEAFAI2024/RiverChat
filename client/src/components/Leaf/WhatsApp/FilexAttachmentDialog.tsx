import { useEffect, useRef, useState } from 'react';
import { dataService } from 'librechat-data-provider';
import type { FilexFileEntry, FilexNativeSession } from 'librechat-data-provider';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@librechat/client';
import { ArrowLeft, File as FileIcon, Folder, LoaderCircle } from 'lucide-react';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import useLocalize from '~/hooks/useLocalize';

const MAX_WHATSAPP_FILE_BYTES = 100 * 1024 * 1024;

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
}: {
  userId: string;
  select: (file: File) => void;
  close: () => void;
}) {
  const localize = useLocalize();
  const context = useLeafContext(userId);
  const [projectId, setProjectId] = useState('');
  const [session, setSession] = useState<FilexNativeSession>();
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<FilexFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string>();
  const requestGeneration = useRef(0);
  const controller = useRef<AbortController>();
  const projects =
    context.data?.groups.filter(
      (group) => group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED'),
    ) ?? [];

  useEffect(
    () => () => {
      controller.current?.abort();
      requestGeneration.current += 1;
    },
    [],
  );

  const openProject = async (id: string) => {
    setProjectId(id);
    setSession(undefined);
    setPath('');
    setEntries([]);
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
    } catch {
      if (generation === requestGeneration.current) {
        setError(localize('com_ui_whatsapp_filex_unavailable'));
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  };

  const selectFile = async (entry: FilexFileEntry) => {
    if (
      !session ||
      entry.directory ||
      entry.unsupported ||
      !isSafeRelativePath(entry.path) ||
      entry.path.split('/').at(-1) !== entry.name ||
      (entry.size !== null && entry.size > MAX_WHATSAPP_FILE_BYTES)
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
      if (!(response.data instanceof Blob) || response.data.size > MAX_WHATSAPP_FILE_BYTES) {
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

  return (
    <Dialog open onOpenChange={(open) => !open && !downloading && close()}>
      <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{localize('com_ui_whatsapp_filex_title')}</DialogTitle>
          <DialogDescription>{localize('com_ui_whatsapp_filex_description')}</DialogDescription>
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
          {session && !loading && !error && entries.length === 0 && (
            <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_filex_empty')}</p>
          )}
          {session && entries.length > 0 && (
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {entries.map((entry) => {
                const tooLarge = entry.size !== null && entry.size > MAX_WHATSAPP_FILE_BYTES;
                const validPath = isSafeRelativePath(entry.path);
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
                    {tooLarge && (
                      <span className="text-text-secondary text-xs">
                        {localize('com_ui_whatsapp_filex_too_large')}
                      </span>
                    )}
                  </Button>
                );
              })}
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
