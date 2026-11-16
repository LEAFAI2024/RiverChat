import { useEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button } from '@librechat/client';
import { useSearchParams } from 'react-router-dom';
import { FileManager } from '@brftech/filex-react';
import { dataService, filexNativeBase, QueryKeys } from 'librechat-data-provider';
import type { ExplorerConfig } from '@brftech/filex-react';
import type { DragEvent } from 'react';
import type { FileSelection } from './Preview';
import type { DroppedFile } from './drop';
import { useLeafContext, useLeafConversationRoom } from '~/data-provider/Leaf/hooks';
import { useAuthContext, useLocalize } from '~/hooks';
import { collectDroppedFiles } from './drop';
import Preview from './Preview';
import Upload from './Upload';

type FilexDownloadErrorKey =
  | 'com_ui_filex_download_failed'
  | 'com_ui_filex_download_invalid_path'
  | 'com_ui_filex_download_unauthorized'
  | 'com_ui_filex_download_denied'
  | 'com_ui_filex_download_resource_changed'
  | 'com_ui_filex_download_too_large';

function openOfficeWorkspace(selection: FileSelection, conversationId?: string): void {
  const url = new URL('/office-preview', window.location.origin);
  url.searchParams.set('sourceKind', 'filex');
  url.searchParams.set('projectId', selection.projectId);
  url.searchParams.set('path', selection.path);
  url.searchParams.set('resourceId', selection.resourceId);
  url.searchParams.set('fileName', selection.name);
  if (conversationId && conversationId !== 'new' && conversationId.length <= 256) {
    url.searchParams.set('conversationId', conversationId);
  }
  window.open(url.toString(), '_blank', 'noopener,noreferrer');
}

/** Native FileX UI, backed by RiverChat authentication and the employee's confined credential. */
export default function FilexWorkspace() {
  const localize = useLocalize();
  const { user, token } = useAuthContext();
  const currentToken = useRef(token);
  const explorerRef = useRef<HTMLElement | null>(null);
  currentToken.current = token;
  const [params] = useSearchParams();
  const [failed, setFailed] = useState(false);
  const [mount, setMount] = useState(0);
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const [downloadCount, setDownloadCount] = useState(0);
  const [downloadError, setDownloadError] = useState<FilexDownloadErrorKey | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<{
    id: number;
    resourceId: string;
    files: DroppedFile[];
  } | null>(null);
  const [dropError, setDropError] = useState<'read' | 'unavailable' | null>(null);
  const [readingDrop, setReadingDrop] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dropGeneration = useRef(0);
  const dropScope = useRef(0);
  const dragDepth = useRef(0);
  const handledDropTransfers = useRef(new WeakSet<DataTransfer>());
  const conversationId = params.get('conversationId') ?? undefined;
  const bound = !!conversationId && conversationId !== 'new';
  const context = useLeafContext(user?.id ?? '');
  const roomQuery = useLeafConversationRoom(
    user?.id ?? '',
    conversationId,
    !!context.data && !context.locked,
  );
  const room = bound ? roomQuery.data : context.data?.room;
  const groupId = room?.type === 'single' ? room.groupIds[0] : undefined;
  const group = context.data?.groups.find((item) => item.groupId === groupId);
  useEffect(() => {
    setFailed(false);
    setSelection(null);
  }, [groupId, user?.id]);
  const ready =
    !!group?.snapshot && ['FRESH', 'CACHED'].includes(group.state) && room?.state === 'READY';
  const session = useQuery(
    [QueryKeys.filexNativeSession, user?.id, groupId],
    () => {
      if (!groupId) throw new Error('FILEX_GROUP_REQUIRED');
      return dataService.getFilexNativeSession(groupId);
    },
    {
      enabled:
        !!user?.id &&
        !!token &&
        ready &&
        !context.locked &&
        !context.isError &&
        !(bound && roomQuery.isError),
      retry: (failureCount, error) => failureCount < 1 && isTransientFilexSessionError(error),
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
  const uploadCapability = useQuery(
    [QueryKeys.filexUploadCapability, user?.id, groupId, session.data?.resourceId],
    ({ signal }) => {
      if (!groupId || !session.data) throw new Error('FILEX_GROUP_REQUIRED');
      return dataService.getFilexUploadCapability(groupId, session.data.resourceId, signal);
    },
    {
      enabled: !!session.data && ready && !context.locked && !context.isError,
      retry: false,
      cacheTime: 0,
    },
  );
  const capability = uploadCapability.data;
  const resourceId = session.data?.resourceId;
  const canUpload =
    !session.isError &&
    session.failureCount === 0 &&
    !failed &&
    !retrying &&
    !uploadCapability.isError &&
    capability?.status === 'ready' &&
    capability.resourceId === resourceId;

  useEffect(() => {
    setDroppedFiles(null);
    setDropError(null);
    setReadingDrop(false);
    setDraggingFiles(false);
    dragDepth.current = 0;
    return () => {
      dropScope.current += 1;
    };
  }, [canUpload, groupId, resourceId, user?.id]);

  const retryFilex = async () => {
    setRetrying(true);
    try {
      const result = await session.refetch();
      if (result.isSuccess) {
        setFailed(false);
        setMount((value) => value + 1);
      }
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    setDownloadError(null);
    setDownloadCount(0);
    const nativeSession = session.data;
    if (!groupId || !nativeSession) return;
    const originalOpen = window.open;
    const nativeBase = new URL(filexNativeBase(groupId), window.location.origin).pathname.replace(
      /\/$/,
      '',
    );
    const controllers = new Set<AbortController>();
    const objectUrls = new Set<string>();
    let mounted = true;
    let activeDownloads = 0;

    // FileX 0.59 opens download URLs with window.open, which cannot carry this host's Bearer token.
    // Bridge only this group's native manager download to the already authorized content API.
    const authenticatedOpen: typeof window.open = (url, target, features) => {
      let destination: URL;
      try {
        destination = new URL(url?.toString() ?? '', window.location.href);
      } catch {
        return originalOpen.call(window, url, target, features);
      }
      if (
        destination.origin !== window.location.origin ||
        destination.pathname !== `${nativeBase}/api/files/manager` ||
        destination.searchParams.get('action') !== 'download'
      )
        return originalOpen.call(window, url, target, features);

      const relativePath = filexRelativePathFromManagerPath(
        nativeSession.rootPath,
        destination.searchParams.get('path'),
      );
      setDownloadError(relativePath ? null : 'com_ui_filex_download_invalid_path');
      if (!relativePath) return null;

      const controller = new AbortController();
      controllers.add(controller);
      activeDownloads += 1;
      setDownloadCount(activeDownloads);
      void dataService
        .getFilexFileContent(groupId, relativePath, nativeSession.resourceId, controller.signal)
        .then(({ data }) => {
          if (!mounted) return;
          if (!(data instanceof Blob)) throw new Error('FILEX_DOWNLOAD_RESPONSE_INVALID');
          const objectUrl = URL.createObjectURL(data);
          objectUrls.add(objectUrl);
          const anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = relativePath.split('/').at(-1) ?? '';
          anchor.style.display = 'none';
          document.body.append(anchor);
          try {
            anchor.click();
          } finally {
            anchor.remove();
            window.setTimeout(() => {
              URL.revokeObjectURL(objectUrl);
              objectUrls.delete(objectUrl);
            }, 30_000);
          }
        })
        .catch((error: unknown) => {
          if (!mounted || controller.signal.aborted) return;
          setDownloadError(filexDownloadErrorKey(error));
        })
        .finally(() => {
          controllers.delete(controller);
          activeDownloads = Math.max(0, activeDownloads - 1);
          if (mounted) setDownloadCount(activeDownloads);
        });
      return null;
    };

    window.open = authenticatedOpen;
    return () => {
      mounted = false;
      if (window.open === authenticatedOpen) window.open = originalOpen;
      for (const controller of controllers) controller.abort();
      for (const objectUrl of objectUrls) URL.revokeObjectURL(objectUrl);
      objectUrls.clear();
    };
  }, [groupId, session.data]);

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    if (!canUpload) return;
    dragDepth.current += 1;
    setDraggingFiles(true);
  };
  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canUpload ? 'copy' : 'none';
  };
  const handleDragLeave = () => {
    if (dragDepth.current === 0) return;
    dragDepth.current -= 1;
    if (dragDepth.current === 0) setDraggingFiles(false);
  };
  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    const transfer = event.dataTransfer;
    if (!Array.from(transfer.types).includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (handledDropTransfers.current.has(transfer)) return;
    handledDropTransfers.current.add(transfer);
    dragDepth.current = 0;
    setDraggingFiles(false);
    setDropError(null);
    if (!canUpload || !session.data) {
      if (!session.isError) setDropError('unavailable');
      return;
    }
    const scope = dropScope.current;
    setReadingDrop(true);
    try {
      const files = await collectDroppedFiles(transfer);
      if (scope !== dropScope.current) return;
      setDroppedFiles({ id: ++dropGeneration.current, resourceId: session.data.resourceId, files });
    } catch {
      if (scope === dropScope.current) setDropError('read');
    } finally {
      if (scope === dropScope.current) setReadingDrop(false);
    }
  };

  const config = useMemo<ExplorerConfig | undefined>(() => {
    if (!session.data || !groupId || !token || !user) return undefined;
    const base = filexNativeBase(groupId);
    return {
      // FileX operations are confined to the current project and resource revision.
      endpoint: `${base}/api/files/manager?uiBase=${encodeURIComponent(new URL(base, window.location.origin).pathname)}&resourceId=${encodeURIComponent(session.data.resourceId)}`,
      capabilities: `${base}/api/files/capabilities`,
      limits: `${base}/api/files/limits`,
      me: `${base}/api/auth/me`,
      copy: `${base}/api/files/copy?resourceId=${encodeURIComponent(session.data.resourceId)}`,
      opsList: `${base}/api/files/ops?resourceId=${encodeURIComponent(session.data.resourceId)}`,
      // Native 0.59 upload polling/cancellation is not reliable; the host verifies writes.
      permissions: canUpload
        ? ['files.download', 'files.create', 'files.rename', 'files.delete']
        : ['files.download'],
      permissionsByFolder: [],
      // This is the host's first-party JWT. FileX credentials stay behind the proxy.
      auth: {
        kind: 'bearer',
        token: () => {
          if (!currentToken.current) throw new Error('AUTHENTICATED_ACTOR_REQUIRED');
          return currentToken.current;
        },
      },
      rootPath: session.data.rootPath,
      initialPath: session.data.rootPath,
      // The confined floor includes the storage name; both panes must qualify it once.
      multiStorageRoot: true,
      pathPersist: 'none',
      // RiverChat authenticates byte reads with headers; native <object> URLs cannot carry them.
      // Use FileX's supported host-open hook and the existing authenticated preview.
      openInHost: true,
      userName: user.name,
      theme: 'auto',
      locale: 'en',
      connections: false,
      plugins: false,
      sideNav: false,
      trashVisible: false,
    };
  }, [session.data, groupId, token, user, canUpload]);
  if (context.locked || context.isError || (bound && roomQuery.isError))
    return (
      <Alert variant="error" className="m-4">
        <p>{localize('com_ui_nextcloud_group_load_failed')}</p>
        {!context.locked && (
          <Button
            variant="outline"
            className="mt-2"
            disabled={retrying}
            onClick={async () => {
              setRetrying(true);
              try {
                const result = await context.refetch();
                if (result.isSuccess && bound) await roomQuery.refetch();
              } finally {
                setRetrying(false);
              }
            }}
          >
            {localize('com_ui_retry')}
          </Button>
        )}
      </Alert>
    );
  if (context.isLoading || (bound && roomQuery.isLoading))
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  if (!ready || !groupId)
    return (
      <Alert variant="warning" className="m-4">
        {localize('com_ui_nextcloud_files_project_required')}
      </Alert>
    );
  if (session.isLoading)
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  const sessionError = (session.isError || failed) && (
    <Alert variant="error" className="m-4">
      <p>{localize('com_ui_filex_unavailable')}</p>
      <Button
        variant="outline"
        className="mt-2"
        disabled={retrying || session.isFetching}
        onClick={retryFilex}
      >
        {localize('com_ui_retry')}
      </Button>
    </Alert>
  );
  if (
    failed ||
    (session.isError && (!session.data || !isTransientFilexSessionError(session.error)))
  )
    return sessionError;
  if (!config || !user)
    return (
      <p role="status" className="p-4">
        {localize('com_ui_loading')}
      </p>
    );
  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {sessionError}
      {downloadCount > 0 && (
        <p role="status" className="px-4 py-2">
          {localize('com_ui_filex_download_in_progress')}
        </p>
      )}
      {downloadError && (
        <Alert variant="error" className="m-4">
          {localize(downloadError)}
        </Alert>
      )}
      {dropError && (
        <Alert variant="error" className="m-4">
          {localize(
            dropError === 'unavailable'
              ? 'com_ui_filex_upload_unavailable'
              : 'com_ui_filex_drop_failed',
          )}
        </Alert>
      )}
      {readingDrop && (
        <p role="status" className="px-4 py-2">
          {localize('com_ui_filex_drop_reading')}
        </p>
      )}
      {draggingFiles && (
        <div className="bg-surface-canvas pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
          <p
            role="status"
            className="border-border-light bg-surface-canvas rounded-lg border-2 border-dashed p-8 text-center text-lg shadow"
          >
            {localize('com_ui_filex_drop_files')}
          </p>
        </div>
      )}
      {uploadCapability.isError && (
        <Alert variant="error" className="m-4">
          {localize('com_ui_filex_upload_unavailable')}
        </Alert>
      )}
      {canUpload && session.data && capability && (
        <Upload
          key={`${user.id}:${groupId}:${session.data.resourceId}`}
          userId={user.id}
          projectId={groupId}
          session={session.data}
          maxUploadBytes={capability.maxUploadBytes}
          onRefresh={() => setMount((value) => value + 1)}
          droppedFiles={droppedFiles}
        />
      )}
      {/* FileX owns listing retry states and action errors. Its generic `error` event
          also covers recoverable refreshes; do not turn one into a failed workspace. */}
      <FileManager
        tabIndex={-1}
        key={`${user?.id}:${groupId}:${session.data?.resourceId}:${mount}`}
        className="block min-h-0 w-full flex-1"
        ref={(element) => {
          explorerRef.current = element;
          if (element) Object.assign(element, { config });
        }}
        onFileOpened={(event) => {
          if (!(event instanceof CustomEvent) || !session.data || !user || !groupId) return;
          // Vue custom elements dispatch emitted arguments as a one-item detail array.
          const payload: unknown = event.detail;
          const detail: unknown =
            Array.isArray(payload) && payload.length === 1 ? payload[0] : payload;
          const prefix = `${session.data.rootPath.replace(/\/$/, '')}/`;
          if (
            typeof detail !== 'object' ||
            detail === null ||
            !('path' in detail) ||
            typeof detail.path !== 'string' ||
            !('basename' in detail) ||
            typeof detail.basename !== 'string'
          ) {
            setFailed(true);
            return;
          }
          const rootParts = session.data.rootPath.split('://');
          const nativePrefix = `brf://${rootParts[0]}/${rootParts[1].replace(/\/$/, '')}/`;
          let relative: string | null = null;
          if (detail.path.startsWith(prefix)) relative = detail.path.slice(prefix.length);
          else if (detail.path.startsWith(nativePrefix))
            relative = detail.path.slice(nativePrefix.length);
          if (!relative) {
            setFailed(true);
            return;
          }
          const nameHasOfficeExtension = /\.(docx|xlsx|pptx|pdf)$/i.test(detail.basename);
          const pathName = relative.split('/').at(-1) ?? '';
          const officeFile = nameHasOfficeExtension || /\.(docx|xlsx|pptx|pdf)$/i.test(pathName);
          const fileSelection = {
            userId: user.id,
            projectId: groupId,
            resourceId: session.data.resourceId,
            path: relative,
            name: nameHasOfficeExtension
              ? detail.basename
              : officeFile
                ? pathName
                : detail.basename,
          };
          if (officeFile) {
            openOfficeWorkspace(fileSelection, conversationId);
            return;
          }
          setSelection(fileSelection);
        }}
      />
      {selection &&
        selection.userId === user?.id &&
        selection.projectId === groupId &&
        selection.resourceId === session.data?.resourceId && (
          <Preview
            selection={selection}
            onClose={() => setSelection(null)}
            returnFocus={explorerRef}
          />
        )}
    </div>
  );
}

function isTransientFilexSessionError(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  const status = error.response?.status;
  return status == null || status === 408 || status === 429 || status >= 500;
}

function filexRelativePathFromManagerPath(rootPath: string, path: string | null): string | null {
  if (!path || path.includes('\\')) return null;
  const separator = rootPath.indexOf('://');
  if (separator <= 0) return null;
  const storage = rootPath.slice(0, separator);
  const root = rootPath.slice(separator + 3).replace(/^\/+|\/+$/g, '');
  const prefixes = [`${rootPath.replace(/\/+$/, '')}/`, `brf://${storage}/${root}/`];
  const prefix = prefixes.find((candidate) => path.startsWith(candidate));
  if (!prefix) return null;
  const relativePath = path.slice(prefix.length);
  if (relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..'))
    return null;
  return relativePath;
}

function filexDownloadErrorKey(error: unknown): FilexDownloadErrorKey {
  if (!isAxiosError(error)) return 'com_ui_filex_download_failed';
  const status = error.response?.status;
  if (status === 401) return 'com_ui_filex_download_unauthorized';
  if (status === 403) return 'com_ui_filex_download_denied';
  if (status === 409) return 'com_ui_filex_download_resource_changed';
  if (status === 413) return 'com_ui_filex_download_too_large';
  return 'com_ui_filex_download_failed';
}
