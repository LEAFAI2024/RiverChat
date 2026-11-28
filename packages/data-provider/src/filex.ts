export interface FilexNativeSession {
  status: 'ready';
  resourceId: string;
  groupId: string;
  rootPath: string;
  displayName: string;
  canShareLinks?: boolean;
}

export type FilexUploadCapability =
  | { status: 'disabled' }
  | {
      status: 'ready';
      resourceId: string;
      maxUploadBytes: number;
    };

export interface FilexUploadReceipt {
  name: string;
  /** Path relative to the configured project documents root. */
  path: string;
  size: number;
  sha256: string;
}

export interface FilexFileEntry {
  name: string;
  path: string;
  directory: boolean;
  modified: string | null;
  size: number | null;
  contentType: string | null;
  unsupported: boolean;
}

export interface FilexFilesPage {
  resource: { id: string; projectId: string; displayName: string };
  path: string;
  entries: FilexFileEntry[];
}

export interface FilexSearchPage extends FilexFilesPage {
  total: number;
  truncated: boolean;
}

export interface FilexOpenTarget {
  projectId: string;
  resourceId: string;
  path: string;
  fileName: string;
  directory: boolean;
}

/** Build the same authenticated, project-scoped open route used by FileX tool results. */
export function filexOpenUrl(
  groupId: string,
  resourceId: string,
  path: string,
  name: string,
  directory = false,
): string {
  const query = new URLSearchParams({ projectId: groupId, resourceId, path, fileName: name });
  if (directory) query.set('kind', 'folder');
  return `/files/open?${query}`;
}

/** Markdown link formatter shared by assistant tool results and FileX-to-Agent prompts. */
export function filexMarkdownLink(name: string, openUrl: string): string {
  const escapedName = name.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return `[${escapedName}](<${openUrl}>)`;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function parseFilexOpenUrl(openUrl: string): FilexOpenTarget | null {
  if (!openUrl.startsWith('/files/open?') || openUrl.startsWith('//')) return null;

  let url: URL;
  try {
    url = new URL(openUrl, 'https://riverchat.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://riverchat.invalid' || url.pathname !== '/files/open' || url.hash)
    return null;

  const projectIds = url.searchParams.getAll('projectId');
  const resourceIds = url.searchParams.getAll('resourceId');
  const paths = url.searchParams.getAll('path');
  const fileNames = url.searchParams.getAll('fileName');
  const kinds = url.searchParams.getAll('kind');
  const knownParameters = new Set(['projectId', 'resourceId', 'path', 'fileName', 'kind']);
  const path = paths[0];
  const pathSegments = path?.split('/') ?? [];
  const fileName = fileNames[0];
  const directory = kinds[0] === 'folder';
  if (
    [...url.searchParams.keys()].some((key) => !knownParameters.has(key)) ||
    projectIds.length !== 1 ||
    !/^[1-9]\d{0,15}$/.test(projectIds[0]) ||
    resourceIds.length !== 1 ||
    !/^[A-Za-z0-9_-]+:[1-9]\d*$/.test(resourceIds[0]) ||
    paths.length !== 1 ||
    kinds.length > 1 ||
    (kinds.length === 1 && !directory) ||
    (path === '' && !directory) ||
    path === undefined ||
    path.length > 1024 ||
    path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('//') ||
    path.includes('\\') ||
    hasControlCharacters(path) ||
    (path !== '' &&
      pathSegments.some((segment) => !segment || segment === '.' || segment === '..')) ||
    fileNames.length !== 1 ||
    !fileName ||
    fileName.length > 255 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    hasControlCharacters(fileName) ||
    (path !== '' && fileName !== pathSegments[pathSegments.length - 1])
  )
    return null;

  return {
    projectId: projectIds[0],
    resourceId: resourceIds[0],
    path,
    fileName,
    directory,
  };
}

/**
 * Resolve a server-provided FileX open route under the app's configured base path.
 * The URL must remain a root-relative RiverChat route; external hosts and other paths
 * are rejected so a tool result cannot turn this into an arbitrary navigation.
 */
export function resolveFilexOpenUrl(openUrl: string, basePath = ''): string | null {
  const target = parseFilexOpenUrl(openUrl);
  if (!target) return null;

  if (
    basePath !== '' &&
    (!basePath.startsWith('/') || basePath.startsWith('//') || /[?#]/.test(basePath))
  )
    return null;
  const baseSegments = basePath.split('/').filter(Boolean);
  if (baseSegments.some((segment) => segment === '.' || segment === '..')) return null;
  const prefix = baseSegments.length > 0 ? `/${baseSegments.join('/')}` : '';
  const query = new URLSearchParams({
    projectId: target.projectId,
    resourceId: target.resourceId,
    path: target.path,
    fileName: target.fileName,
  });
  if (target.directory) query.set('kind', 'folder');
  return `${prefix}/files/open?${query.toString()}`;
}
