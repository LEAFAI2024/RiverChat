import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button } from '@librechat/client';
import { useSearchParams } from 'react-router-dom';
import { FileManager } from '@brftech/filex-react';
import { applyAccountDensity } from '@brftech/filex-core';
import { dataService, filexNativeBase, QueryKeys } from 'librechat-data-provider';
import type { ExplorerConfig } from '@brftech/filex-react';
import type { FileSelection } from './Preview';
import { useLeafContext, useLeafConversationRoom } from '~/data-provider/Leaf/hooks';
import { useAuthContext, useLocalize } from '~/hooks';
import Preview from './Preview';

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

function initialFolderPath(rootPath: string, relativePath: string | null): string | null {
  if (relativePath == null || relativePath === '') return rootPath;
  if (
    relativePath.length > 1024 ||
    relativePath.startsWith('/') ||
    relativePath.includes('\\') ||
    relativePath.includes('//') ||
    /[\u0000-\u001f\u007f]/.test(relativePath) ||
    relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  )
    return null;
  return `${rootPath.replace(/\/+$/, '')}/${relativePath}`;
}

/** Native FileX UI, backed by RiverChat authentication and the project's confined proxy identity. */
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
  useLayoutEffect(() => {
    applyAccountDensity('compact');
  }, []);
  const conversationId = params.get('conversationId') ?? undefined;
  const requestedProjectId = params.get('projectId');
  const requestedPath = params.get('path');
  const requestedResourceId = params.get('resourceId');
  const bound = !!conversationId && conversationId !== 'new';
  const context = useLeafContext(user?.id ?? '');
  const roomQuery = useLeafConversationRoom(
    user?.id ?? '',
    conversationId,
    !!context.data && !context.locked,
  );
  const room = bound ? roomQuery.data : context.data?.room;
  const roomGroupId = room?.type === 'single' ? room.groupIds[0] : undefined;
  const requestedGroup = requestedProjectId
    ? context.data?.groups.find((item) => item.groupId === requestedProjectId)
    : undefined;
  const requestedGroupMatchesRoom = !bound || roomGroupId === requestedProjectId;
  const invalidFolderTarget =
    requestedProjectId != null && (!requestedGroup || !requestedGroupMatchesRoom);
  const groupId = requestedProjectId
    ? invalidFolderTarget
      ? undefined
      : requestedProjectId
    : roomGroupId;
  const group = context.data?.groups.find((item) => item.groupId === groupId);
  useEffect(() => {
    setFailed(false);
    setSelection(null);
  }, [groupId, user?.id]);
  const ready =
    !!group?.snapshot &&
    ['FRESH', 'CACHED'].includes(group.state) &&
    (requestedProjectId != null || room?.state === 'READY');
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
  const activeSession = session.data?.status === 'ready' ? session.data : undefined;
  const requestedInitialPath = activeSession
    ? initialFolderPath(activeSession.rootPath, requestedPath)
    : null;
  const uploadCapability = useQuery(
    [QueryKeys.filexUploadCapability, user?.id, groupId, activeSession?.resourceId],
    ({ signal }) => {
      if (!groupId || !activeSession) throw new Error('FILEX_GROUP_REQUIRED');
      return dataService.getFilexUploadCapability(groupId, activeSession.resourceId, signal);
    },
    {
      enabled: !!activeSession && ready && !context.locked && !context.isError,
      retry: false,
      cacheTime: 0,
    },
  );
  const capability = uploadCapability.data;
  const resourceId = activeSession?.resourceId;
  const canUpload =
    !session.isError &&
    session.failureCount === 0 &&
    !failed &&
    !retrying &&
    !uploadCapability.isError &&
    capability?.status === 'ready' &&
    capability.resourceId === resourceId;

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
    const nativeSession = activeSession;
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
  }, [groupId, activeSession]);

  const config = useMemo<ExplorerConfig | undefined>(() => {
    if (!activeSession || !groupId || !token || !user) return undefined;
    const base = filexNativeBase(groupId);
    const resourceQuery = `?resourceId=${encodeURIComponent(activeSession.resourceId)}`;
    return {
      // FileX operations are confined to the current project and resource revision.
      endpoint: `${base}/api/files/manager?uiBase=${encodeURIComponent(new URL(base, window.location.origin).pathname)}&resourceId=${encodeURIComponent(activeSession.resourceId)}`,
      capabilities: `${base}/api/files/capabilities${resourceQuery}`,
      limits: `${base}/api/files/limits${resourceQuery}`,
      me: `${base}/api/auth/me${resourceQuery}`,
      copy: `${base}/api/files/copy?resourceId=${encodeURIComponent(activeSession.resourceId)}`,
      opsList: `${base}/api/files/ops?resourceId=${encodeURIComponent(activeSession.resourceId)}`,
      // Native 0.59 upload polling/cancellation is not reliable; the host verifies writes.
      permissions: canUpload
        ? ['files.download', 'files.create', 'files.rename', 'files.delete']
        : ['files.download'],
      permissionsByFolder: canUpload ? ['files.create', 'files.rename', 'files.delete'] : [],
      // This is the host's first-party JWT. FileX credentials stay behind the proxy.
      auth: {
        kind: 'bearer',
        token: () => {
          if (!currentToken.current) throw new Error('AUTHENTICATED_ACTOR_REQUIRED');
          return currentToken.current;
        },
      },
      rootPath: activeSession.rootPath,
      initialPath: requestedInitialPath ?? activeSession.rootPath,
      // The confined floor includes the storage name; both panes must qualify it once.
      multiStorageRoot: true,
      pathPersist: 'none',
      // RiverChat authenticates byte reads with headers; native <object> URLs cannot carry them.
      // Use FileX's supported host-open hook and the existing authenticated preview.
      openInHost: true,
      userName: user.name,
      theme: 'auto',
      locale: 'en',
      // This project-confined embed should not spend rows on extra navigation panels.
      uiProfile: 'simple',
      showInfoPanel: false,
      connections: false,
      plugins: false,
      sideNav: false,
      trashVisible: false,
    };
  }, [activeSession, groupId, token, user, canUpload, requestedInitialPath]);
  if (invalidFolderTarget || (requestedPath != null && activeSession && !requestedInitialPath))
    return (
      <Alert variant="error" className="m-4">
        {localize('com_ui_filex_open_invalid')}
      </Alert>
    );
  if (requestedResourceId && activeSession && activeSession.resourceId !== requestedResourceId)
    return (
      <Alert variant="error" className="m-4">
        {localize('com_ui_filex_open_invalid')}
      </Alert>
    );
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
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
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
      {uploadCapability.isError && (
        <Alert variant="error" className="m-4">
          {localize('com_ui_filex_upload_unavailable')}
        </Alert>
      )}
      {/* FileX owns listing retry states and action errors. Its generic `error` event
          also covers recoverable refreshes; do not turn one into a failed workspace. */}
      <FileManager
        tabIndex={-1}
        key={`${user?.id}:${groupId}:${activeSession?.resourceId}:${mount}`}
        className="block min-h-0 w-full flex-1"
        ref={(element) => {
          explorerRef.current = element;
          if (element) Object.assign(element, { config });
        }}
        onFileOpened={(event) => {
          if (!(event instanceof CustomEvent) || !activeSession || !user || !groupId) return;
          // Vue custom elements dispatch emitted arguments as a one-item detail array.
          const payload: unknown = event.detail;
          const detail: unknown =
            Array.isArray(payload) && payload.length === 1 ? payload[0] : payload;
          const prefix = `${activeSession.rootPath.replace(/\/$/, '')}/`;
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
          const rootParts = activeSession.rootPath.split('://');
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
            resourceId: activeSession.resourceId,
            path: relative,
            name: nameHasOfficeExtension || !officeFile ? detail.basename : pathName,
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
        selection.resourceId === activeSession?.resourceId && (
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
